/** Variables d'environnement (.env). */
export default () => {
  const env = process.env;
  if (env.NODE_ENV === 'production' && (!env.JWT_SECRET || env.JWT_SECRET === 'change-me')) {
    throw new Error('JWT_SECRET doit être défini en production');
  }
  return {
    port: parseInt(env.PORT ?? '3000', 10),
    mongodbUri: env.MONGODB_URI ?? 'mongodb://localhost:27017/safelens',
    jwtSecret: env.JWT_SECRET ?? 'change-me',
    jwtExpiresMinutes: parseInt(env.JWT_EXPIRES_MINUTES ?? '720', 10),
    storageDir: env.STORAGE_DIR ?? 'uploads',
    /** Modèles de parole pour les téléphones (npm run voice:get). */
    voiceDir: env.VOICE_DIR ?? 'voice-models',
    aiServiceUrl: env.AI_SERVICE_URL ?? '',
    /** Adresse du site web, pour les liens dans les e-mails. */
    webUrl: (env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
    mail: {
      host: env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(env.SMTP_PORT || '465', 10),
      user: (env.SMTP_USER ?? '').trim(),
      // Google affiche le mot de passe d'application en 4 groupes : les espaces ne comptent pas.
      pass: (env.SMTP_PASS ?? '').replace(/\s+/g, ''),
      from: (env.MAIL_FROM ?? '').trim(),
      // Adresses de démonstration, qui n'existent pas : ni e-mail ni code de connexion.
      exemptDomains: (env.OTP_EXEMPT_DOMAINS ?? (env.NODE_ENV === 'production' ? '' : 'safelens.tn')).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
      console: env.NODE_ENV !== 'production',
    },
    /** Alertes sur le téléphone, application fermée (ntfy, gratuit). NTFY_URL=off pour couper, ou l'adresse de son propre serveur. */
    ntfyUrl: env.NTFY_URL === 'off' ? '' : (env.NTFY_URL || (env.NODE_ENV === 'test' ? '' : 'https://ntfy.sh')).replace(/\/+$/, ''),
    /** Météo des sites (Open-Meteo, gratuit pour un usage non commercial). WEATHER=off pour couper. */
    weatherEnabled: env.WEATHER !== 'off' && env.NODE_ENV !== 'test',
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
    admin: {
      email: env.ADMIN_EMAIL ?? 'admin@safelens.tn',
      password: env.ADMIN_PASSWORD ?? 'Admin@2026',
      name: env.ADMIN_NAME ?? 'Administrateur DerrickSafe',
    },
  };
};
