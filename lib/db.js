// Satu koneksi Prisma dipakai ulang selama fungsi Vercel masih hangat.
const {PrismaClient} = require('@prisma/client');

const prisma = globalThis.__prisma || new PrismaClient();
globalThis.__prisma = prisma;

module.exports = prisma;
