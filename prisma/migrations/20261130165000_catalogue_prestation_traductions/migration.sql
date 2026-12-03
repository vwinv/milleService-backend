CREATE TABLE "catalogue_prestation_traductions" (
  "id" TEXT NOT NULL,
  "catalogue_prestation_id" TEXT NOT NULL,
  "locale" TEXT NOT NULL,
  "libelle" TEXT NOT NULL,

  CONSTRAINT "catalogue_prestation_traductions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "catalogue_prestation_traductions_catalogue_prestation_id_locale_key"
  ON "catalogue_prestation_traductions"("catalogue_prestation_id", "locale");

CREATE INDEX "catalogue_prestation_traductions_locale_idx"
  ON "catalogue_prestation_traductions"("locale");

ALTER TABLE "catalogue_prestation_traductions"
  ADD CONSTRAINT "catalogue_prestation_traductions_catalogue_prestation_id_fkey"
  FOREIGN KEY ("catalogue_prestation_id") REFERENCES "catalogue_prestations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "catalogue_prestation_traductions" (
  "id",
  "catalogue_prestation_id",
  "locale",
  "libelle"
)
SELECT
  'trad_carrelage_' || t.ordre || '_' || t.locale,
  'catalogue_carrelage_' || t.ordre,
  t.locale,
  t.libelle
FROM (
  VALUES
    (1, 'en', 'Measuring and tile layout'),
    (1, 'es', 'Toma de medidas y replanteo'),
    (1, 'pt', 'Medição e paginação'),
    (1, 'ar', 'أخذ المقاسات والتخطيط'),
    (2, 'en', 'Surface preparation'),
    (2, 'es', 'Preparación del soporte'),
    (2, 'pt', 'Preparação do suporte'),
    (2, 'ar', 'تجهيز السطح'),
    (3, 'en', 'Wall tiling'),
    (3, 'es', 'Colocación de azulejo en pared'),
    (3, 'pt', 'Assentamento de azulejo de parede'),
    (3, 'ar', 'تركيب بلاط الجدران'),
    (4, 'en', 'Floor tiling'),
    (4, 'es', 'Colocación de baldosa en el suelo'),
    (4, 'pt', 'Assentamento de piso'),
    (4, 'ar', 'تركيب بلاط الأرض'),
    (5, 'en', 'Slope forming'),
    (5, 'es', 'Realización de pendientes'),
    (5, 'pt', 'Execução de caimentos'),
    (5, 'ar', 'تنفيذ الميول'),
    (6, 'en', 'Grouting and finishing'),
    (6, 'es', 'Junteado y acabados'),
    (6, 'pt', 'Rejuntamento e acabamentos'),
    (6, 'ar', 'الترويب والتشطيب'),
    (7, 'en', 'Tile repair'),
    (7, 'es', 'Reparación de baldosas'),
    (7, 'pt', 'Reparação de azulejo'),
    (7, 'ar', 'إصلاح البلاط')
) AS t(ordre, locale, libelle);
