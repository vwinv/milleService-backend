import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

let cs = process.env.DATABASE_URL;
if (!cs) throw new Error('DATABASE_URL required');
if (!cs.includes('sslmode=')) cs += (cs.includes('?') ? '&' : '?') + 'sslmode=require';
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: cs }) });

async function main() {
  const rows = await prisma.entreprise.findMany({
    select: { id: true, nom: true, slug: true, emailContact: true },
  });
  console.log('entreprises', rows);
  const mega = rows.find(
    (r) =>
      r.nom.toLowerCase() === 'mega' || r.emailContact === 'aminasow98@gmail.com',
  );
  if (!mega) {
    console.log('MEGA not found');
    return;
  }
  if (mega.slug !== 'mega') {
    await prisma.entreprise.update({
      where: { id: mega.id },
      data: { slug: 'mega' },
    });
    console.log('slug set to mega');
  } else {
    console.log('slug already mega');
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
