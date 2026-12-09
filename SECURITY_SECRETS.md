# Rotation des secrets (critique)

Des secrets ont pu être exposés dans l’historique git du dépôt backend.
Après déploiement des correctifs auth, **faire tourner** au minimum :

1. `JWT_SECRET` (invalide toutes les sessions en cours)
2. `DATABASE_URL` / mot de passe Postgres si l’URL a fuité
3. `CLOUDINARY_API_SECRET`
4. Compte de service Firebase / `FCM_SERVICE_ACCOUNT_JSON`
5. `PAYDUNYA_*` / `SAMIRPAY_SECRET_KEY`
6. `SMTP_PASS`
7. `YAS_SMS_AUTHORIZATION`
8. `GOOGLE_MAPS_API_KEY` (restreindre par HTTP referrer / IP / package)
9. Clés Stripe si live

Puis, hors CI, purger l’historique (ex. `git filter-repo`) et forcer un nouveau remote si nécessaire.
Ne jamais re-committer `.env`.
