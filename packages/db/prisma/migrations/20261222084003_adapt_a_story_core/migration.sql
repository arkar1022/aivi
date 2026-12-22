-- CreateEnum
CREATE TYPE "CreationMode" AS ENUM ('AI_GENERATED', 'ADAPTATION');

-- CreateEnum
CREATE TYPE "ProjectStyleMode" AS ENUM ('REALISTIC', 'CARTOON', 'CUSTOM');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "creationMode" "CreationMode" NOT NULL DEFAULT 'AI_GENERATED',
ADD COLUMN     "sourceText" TEXT,
ADD COLUMN     "styleMode" "ProjectStyleMode" NOT NULL DEFAULT 'REALISTIC';
