-- AlterEnum
ALTER TYPE "SubClipImageSource" ADD VALUE 'MUSE_DIRECT';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "motionProvider" TEXT NOT NULL DEFAULT 'auto';
