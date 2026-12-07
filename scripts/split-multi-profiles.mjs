/**
 * Sépare les comptes multi-profil (particulier / prestataire / entreprise).
 * Usage: DATABASE_URL=... node scripts/split-multi-profiles.mjs
 */
import bcrypt from "bcrypt";
import pg from "pg";
import { randomBytes } from "crypto";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL manquant");
  process.exit(1);
}

function cuidLike() {
  return `cmx${randomBytes(12).toString("hex")}`;
}

function codeParrainage() {
  return randomBytes(4).toString("hex").toUpperCase();
}

const pool = new pg.Pool({
  connectionString: url,
  ssl: url.includes("render.com") ? { rejectUnauthorized: false } : undefined,
});

async function uniqueEmail(client, base) {
  let email = base.toLowerCase();
  let i = 0;
  while (true) {
    const { rows } = await client.query(
      `SELECT 1 FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      [email],
    );
    if (rows.length === 0) return email;
    i += 1;
    const [local, domain] = base.split("@");
    email = `${local}+split${i}@${domain || "noemail.milleservices.local"}`;
  }
}

async function createUser(client, { email, role, passwordHash }) {
  const id = cuidLike();
  let code = codeParrainage();
  for (let n = 0; n < 8; n++) {
    try {
      await client.query(
        `INSERT INTO users (id, email, password_hash, role, email_verified, code_parrainage, marketing_push_enabled, created_at, updated_at)
         VALUES ($1,$2,$3,$4::"Role", true, $5, true, NOW(), NOW())`,
        [id, email, passwordHash, role, code],
      );
      return id;
    } catch (e) {
      if (String(e.message || "").includes("code_parrainage")) {
        code = codeParrainage();
        continue;
      }
      throw e;
    }
  }
  throw new Error("Impossible de créer un user (code parrainage)");
}

async function main() {
  const passwordHash = await bcrypt.hash("passer1234", 10);
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`
      SELECT u.id, u.email, u.role::text AS role,
        part.id AS part_id, prest.id AS prest_id, ent.id AS ent_id
      FROM users u
      LEFT JOIN particuliers part ON part.user_id = u.id
      LEFT JOIN prestataires prest ON prest.user_id = u.id
      LEFT JOIN entreprises ent ON ent.user_id = u.id
      WHERE (CASE WHEN part.id IS NOT NULL THEN 1 ELSE 0 END)
          + (CASE WHEN prest.id IS NOT NULL THEN 1 ELSE 0 END)
          + (CASE WHEN ent.id IS NOT NULL THEN 1 ELSE 0 END) > 1
      ORDER BY u.email
    `);

    console.log(`Comptes multi-profil: ${rows.length}`);
    let fixed = 0;

    for (const row of rows) {
      await client.query("BEGIN");
      try {
        const hasPart = Boolean(row.part_id);
        const hasPrest = Boolean(row.prest_id);
        const hasEnt = Boolean(row.ent_id);

        // Priorité de conservation sur le user d'origine :
        // 1) entreprise (login e-mail B2B) si présente
        // 2) sinon le rôle courant
        // 3) sinon prestataire
        let keep = null;
        if (hasEnt) keep = "ENTREPRISE";
        else if (row.role === "PARTICULIER" && hasPart) keep = "PARTICULIER";
        else if (row.role === "PRESTATAIRE" && hasPrest) keep = "PRESTATAIRE";
        else if (hasPrest) keep = "PRESTATAIRE";
        else if (hasPart) keep = "PARTICULIER";

        const toMove = [];
        if (hasPart && keep !== "PARTICULIER") toMove.push("PARTICULIER");
        if (hasPrest && keep !== "PRESTATAIRE") toMove.push("PRESTATAIRE");
        if (hasEnt && keep !== "ENTREPRISE") toMove.push("ENTREPRISE");

        for (const kind of toMove) {
          if (kind === "PARTICULIER") {
            const email = await uniqueEmail(
              client,
              `particulier-${String(row.part_id).slice(-8)}@noemail.milleservices.local`,
            );
            const newUserId = await createUser(client, {
              email,
              role: "PARTICULIER",
              passwordHash,
            });
            await client.query(
              `UPDATE particuliers SET user_id = $1, updated_at = NOW() WHERE id = $2`,
              [newUserId, row.part_id],
            );
            console.log(
              `  ${row.email}: particulier → ${email} (${newUserId})`,
            );
          }
          if (kind === "PRESTATAIRE") {
            const email = await uniqueEmail(
              client,
              `prestataire-${String(row.prest_id).slice(-8)}@noemail.milleservices.local`,
            );
            const newUserId = await createUser(client, {
              email,
              role: "PRESTATAIRE",
              passwordHash,
            });
            await client.query(
              `UPDATE prestataires SET user_id = $1, updated_at = NOW() WHERE id = $2`,
              [newUserId, row.prest_id],
            );
            console.log(
              `  ${row.email}: prestataire → ${email} (${newUserId})`,
            );
          }
          if (kind === "ENTREPRISE") {
            const email = await uniqueEmail(
              client,
              `entreprise-${String(row.ent_id).slice(-8)}@noemail.milleservices.local`,
            );
            const newUserId = await createUser(client, {
              email,
              role: "ENTREPRISE",
              passwordHash,
            });
            await client.query(
              `UPDATE entreprises SET user_id = $1, updated_at = NOW() WHERE id = $2`,
              [newUserId, row.ent_id],
            );
            console.log(
              `  ${row.email}: entreprise → ${email} (${newUserId})`,
            );
          }
        }

        await client.query(
          `UPDATE users SET role = $1::"Role", updated_at = NOW() WHERE id = $2`,
          [keep, row.id],
        );
        await client.query("COMMIT");
        fixed += 1;
      } catch (e) {
        await client.query("ROLLBACK");
        console.error(`Échec ${row.email}:`, e.message || e);
      }
    }

    const { rows: left } = await client.query(`
      SELECT count(*)::int AS n FROM users u
      LEFT JOIN particuliers part ON part.user_id = u.id
      LEFT JOIN prestataires prest ON prest.user_id = u.id
      LEFT JOIN entreprises ent ON ent.user_id = u.id
      WHERE (CASE WHEN part.id IS NOT NULL THEN 1 ELSE 0 END)
          + (CASE WHEN prest.id IS NOT NULL THEN 1 ELSE 0 END)
          + (CASE WHEN ent.id IS NOT NULL THEN 1 ELSE 0 END) > 1
    `);
    console.log(`Corrigés: ${fixed}. Restants multi-profil: ${left[0].n}`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
