import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

let connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required');
// Render et bases cloud exigent souvent SSL pour les connexions externes
if (!connectionString.includes('sslmode=')) {
  connectionString += (connectionString.includes('?') ? '&' : '?') + 'sslmode=require';
}
const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

async function main() {
  // Services (catégories)
  const services = [
    { libelle: 'Menuiserie', slug: 'menuiserie' },
    { libelle: 'Plomberie', slug: 'plomberie' },
    { libelle: 'Carrelage', slug: 'carrelage' },
    { libelle: 'Electricite', slug: 'electricite' },
    { libelle: 'Maçonnerie', slug: 'maconnerie' },
  ];
  for (const s of services) {
    await prisma.service.upsert({
      where: { slug: s.slug },
      create: { libelle: s.libelle, slug: s.slug, actif: true },
      update: { libelle: s.libelle, actif: true },
    });
  }
  console.log('Seed services OK');

  const carrelage = await prisma.service.findUnique({ where: { slug: 'carrelage' } });
  if (carrelage) {
    const carrelageTasks: Array<{
      ordre: number;
      libelle: string;
      traductions: Array<{ locale: string; libelle: string }>;
    }> = [
      {
        ordre: 1,
        libelle: 'Prise de mesures et calepinage',
        traductions: [
          { locale: 'en', libelle: 'Measuring and tile layout' },
          { locale: 'es', libelle: 'Toma de medidas y replanteo' },
          { locale: 'pt', libelle: 'Medição e paginação' },
          { locale: 'ar', libelle: 'أخذ المقاسات والتخطيط' },
        ],
      },
      {
        ordre: 2,
        libelle: 'Préparation du support',
        traductions: [
          { locale: 'en', libelle: 'Surface preparation' },
          { locale: 'es', libelle: 'Preparación del soporte' },
          { locale: 'pt', libelle: 'Preparação do suporte' },
          { locale: 'ar', libelle: 'تجهيز السطح' },
        ],
      },
      {
        ordre: 3,
        libelle: 'Pose de carrelage mural',
        traductions: [
          { locale: 'en', libelle: 'Wall tiling' },
          { locale: 'es', libelle: 'Colocación de azulejo en pared' },
          { locale: 'pt', libelle: 'Assentamento de azulejo de parede' },
          { locale: 'ar', libelle: 'تركيب بلاط الجدران' },
        ],
      },
      {
        ordre: 4,
        libelle: 'Pose de carrelage au sol',
        traductions: [
          { locale: 'en', libelle: 'Floor tiling' },
          { locale: 'es', libelle: 'Colocación de baldosa en el suelo' },
          { locale: 'pt', libelle: 'Assentamento de piso' },
          { locale: 'ar', libelle: 'تركيب بلاط الأرض' },
        ],
      },
      {
        ordre: 5,
        libelle: 'Réalisation de pentes',
        traductions: [
          { locale: 'en', libelle: 'Slope forming' },
          { locale: 'es', libelle: 'Realización de pendientes' },
          { locale: 'pt', libelle: 'Execução de caimentos' },
          { locale: 'ar', libelle: 'تنفيذ الميول' },
        ],
      },
      {
        ordre: 6,
        libelle: 'Jointoiement et finitions',
        traductions: [
          { locale: 'en', libelle: 'Grouting and finishing' },
          { locale: 'es', libelle: 'Junteado y acabados' },
          { locale: 'pt', libelle: 'Rejuntamento e acabamentos' },
          { locale: 'ar', libelle: 'الترويب والتشطيب' },
        ],
      },
      {
        ordre: 7,
        libelle: 'Réparation de carrelage',
        traductions: [
          { locale: 'en', libelle: 'Tile repair' },
          { locale: 'es', libelle: 'Reparación de baldosas' },
          { locale: 'pt', libelle: 'Reparação de azulejo' },
          { locale: 'ar', libelle: 'إصلاح البلاط' },
        ],
      },
    ];

    for (const task of carrelageTasks) {
      const id = `catalogue_carrelage_${task.ordre}`;
      await prisma.cataloguePrestation.upsert({
        where: { id },
        create: {
          id,
          serviceId: carrelage.id,
          libelle: task.libelle,
          ordre: task.ordre,
          actif: true,
        },
        update: {
          serviceId: carrelage.id,
          libelle: task.libelle,
          ordre: task.ordre,
          actif: true,
        },
      });
      for (const tr of task.traductions) {
        const tradId = `trad_carrelage_${task.ordre}_${tr.locale}`;
        await prisma.cataloguePrestationTraduction.upsert({
          where: { id: tradId },
          create: {
            id: tradId,
            cataloguePrestationId: id,
            locale: tr.locale,
            libelle: tr.libelle,
          },
          update: {
            cataloguePrestationId: id,
            locale: tr.locale,
            libelle: tr.libelle,
          },
        });
      }
    }
    console.log('Seed catalogue Carrelage OK');
  }

  const offres = [
    {
      code: 'essai_gratuit',
      libelle: 'Essai 1 mois offert',
      description: "Premier mois offert à l'inscription",
      prix: 0,
      dureeMois: 1,
      ordre: 0,
    },
    {
      code: 'mensuel',
      libelle: 'Mensuel',
      description: 'Abonnement 1 mois',
      prix: 5000,
      dureeMois: 1,
      ordre: 1,
    },
    {
      code: 'trimestriel',
      libelle: 'Trimestriel',
      description: 'Abonnement 3 mois (économisez 15%)',
      prix: 12750,
      dureeMois: 3,
      ordre: 2,
    },
    {
      code: 'annuel',
      libelle: 'Annuel',
      description: 'Abonnement 12 mois (économisez 25%)',
      prix: 45000,
      dureeMois: 12,
      ordre: 3,
    },
  ];

  for (const o of offres) {
    await prisma.offre.upsert({
      where: { code: o.code },
      create: o,
      update: { libelle: o.libelle, description: o.description, prix: o.prix, dureeMois: o.dureeMois, ordre: o.ordre },
    });
  }
  console.log('Seed offres OK');

  const offresEntreprises = [
    {
      code: 'ess',
      name: 'Essentiel',
      tag: 'Petites structures',
      featured: false,
      price: 75000,
      unit: 'FCFA HT / mois',
      description:
        "L'entretien régulier de vos bureaux et un dépannage technique chaque mois, sans vous en occuper.",
      cta: "Choisir l'offre Essentiel",
      included: [
        'Ménage des bureaux 2 fois par semaine',
        '1 intervention technique par mois (électricité ou plomberie)',
        'Assistance 24h/7 par téléphone',
        'Facture mensuelle unique',
      ],
      conditions: [
        'Engagement 3 mois, puis sans engagement',
        "1 site, jusqu'à 150 m²",
        'Interventions en plus : tarif prestataire −10 %',
      ],
      advantages: [
        'Prestataires vérifiés',
        'Paiement par virement ou Wave Business',
      ],
      ordre: 1,
    },
    {
      code: 'pro',
      name: 'Pro',
      tag: 'Le plus choisi',
      featured: true,
      price: 180000,
      unit: 'FCFA HT / mois',
      description:
        'Pour les entreprises avec plusieurs sites : entretien, maintenance et un gestionnaire qui suit tout pour vous.',
      cta: "Choisir l'offre Pro",
      included: [
        'Ménage 3 fois par semaine',
        '3 interventions techniques par mois',
        'Entretien de la climatisation chaque trimestre',
        'Espace entreprise : sites et collaborateurs illimités',
        'Gestionnaire de compte dédié',
      ],
      conditions: [
        'Engagement 6 mois',
        "Jusqu'à 3 sites",
        'Interventions en plus : tarif prestataire −15 %',
      ],
      advantages: [
        'Intervention sous 24 h garantie',
        'Rapport mensuel des prestations',
        'Prestataires attitrés par site',
      ],
      ordre: 2,
    },
    {
      code: 'sur',
      name: 'Sur mesure',
      tag: 'Grands comptes',
      featured: false,
      price: null as number | null,
      unit: 'selon vos sites et besoins',
      description:
        'Une offre construite avec vous pour vos sites, vos horaires et vos exigences de service.',
      cta: 'Demander un devis',
      included: [
        'Toutes les prestations Mille Services',
        "Planning d'intervention sur mesure",
        'Sécurité : vidéosurveillance et serrurerie',
        'Équipe de prestataires dédiée',
      ],
      conditions: [
        'Engagement 12 mois',
        'Nombre de sites illimité',
        'Conditions de paiement négociées',
      ],
      advantages: [
        "Intervention d'urgence en moins de 4 h",
        'Reporting et tableau de bord personnalisés',
        'Facturation par site ou par service',
      ],
      ordre: 3,
    },
  ];

  for (const d of offresEntreprises) {
    await prisma.offreEntreprise.upsert({
      where: { code: d.code },
      create: { ...d, actif: true },
      update: { ...d, actif: true },
    });
  }

  const cmpCount = await prisma.offreEntrepriseComparaison.count();
  if (cmpCount === 0) {
    await prisma.offreEntrepriseComparaison.createMany({
      data: [
        { libelle: 'Ménage des bureaux', valeurs: ['2×/semaine', '3×/semaine', 'Sur mesure'], ordre: 1 },
        { libelle: 'Interventions techniques incluses', valeurs: ['1/mois', '3/mois', 'Illimitées'], ordre: 2 },
        { libelle: 'Entretien climatisation', valeurs: ['—', 'Trimestriel', 'Sur mesure'], ordre: 3 },
        { libelle: 'Nombre de sites', valeurs: ['1', "Jusqu'à 3", 'Illimité'], ordre: 4 },
        { libelle: 'Espace entreprise et collaborateurs', valeurs: ['✓', '✓ illimités', '✓ illimités'], ordre: 5 },
        { libelle: 'Gestionnaire de compte dédié', valeurs: ['—', '✓', '✓'], ordre: 6 },
        { libelle: "Délai d'intervention garanti", valeurs: ['—', '24 h', '4 h'], ordre: 7 },
        { libelle: 'Remise sur les interventions en plus', valeurs: ['−10 %', '−15 %', 'Négociée'], ordre: 8 },
        { libelle: 'Engagement', valeurs: ['3 mois', '6 mois', '12 mois'], ordre: 9 },
      ],
    });
  }
  console.log('Seed offres entreprises OK');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
