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
    aiServiceUrl: env.AI_SERVICE_URL ?? '',
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
    admin: {
      email: env.ADMIN_EMAIL ?? 'admin@safelens.tn',
      password: env.ADMIN_PASSWORD ?? 'Admin@2026',
      name: env.ADMIN_NAME ?? 'Administrateur SafeLens',
    },
  };
};
