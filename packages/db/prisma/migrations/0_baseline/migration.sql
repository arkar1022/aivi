-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('DRAFT', 'STORY_READY', 'CHARACTERS_READY', 'SCENES_READY', 'GENERATING', 'EDITING', 'EXPORTED', 'FAILED');

-- CreateEnum
CREATE TYPE "Layout" AS ENUM ('LANDSCAPE', 'PORTRAIT', 'SQUARE');

-- CreateEnum
CREATE TYPE "RefTag" AS ENUM ('CHARACTER', 'STYLE', 'SETTING', 'OTHER');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('PENDING', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'STALE', 'MANUAL');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('REFERENCE', 'CHARACTER_IMAGE', 'SCENE_IMAGE', 'SCENE_IMAGE_PROCESSED', 'CLIP', 'AUDIO', 'SUBTITLE', 'MUSIC', 'UPLOAD', 'RENDER', 'ZIP', 'OBJECT_IMAGE');

-- CreateEnum
CREATE TYPE "AssetSource" AS ENUM ('GENERATED', 'MANUAL_UPLOAD', 'FALLBACK');

-- CreateEnum
CREATE TYPE "SubClipImageSource" AS ENUM ('SCENE_IMAGE', 'FRESH');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('STORY_PLAN', 'CHARACTER_IMAGE', 'SCENE_SCRIPT', 'SCENE_IMAGE', 'VIDEO_CLIP', 'TTS', 'FIT_CHECK', 'RENDER', 'ZIP', 'OBJECT_IMAGE');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'WAITING_CREDENTIAL');

-- CreateEnum
CREATE TYPE "CredStatus" AS ENUM ('HEALTHY', 'COOLDOWN', 'QUOTA_EXHAUSTED', 'INVALID', 'DISABLED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'USER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "ProjectStatus" NOT NULL,
    "layout" "Layout" NOT NULL,
    "style" TEXT NOT NULL,
    "stylePreset" TEXT,
    "targetSeconds" INTEGER NOT NULL,
    "genre" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "tone" TEXT,
    "brief" TEXT NOT NULL,
    "characterNotes" TEXT,
    "language" TEXT NOT NULL DEFAULT 'my-MM',
    "voiceId" TEXT NOT NULL DEFAULT 'my-MM-NilarNeural',
    "speechRate" INTEGER NOT NULL DEFAULT 0,
    "ttsEngine" TEXT NOT NULL DEFAULT 'edge',
    "imageProvider" TEXT NOT NULL DEFAULT 'auto',
    "budgetCapUsd" DECIMAL(65,30),
    "story" JSONB,
    "edl" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferenceImage" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "tag" "RefTag" NOT NULL,
    "characterId" TEXT,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "consentRealPerson" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ReferenceImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Character" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT,
    "role" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "personality" TEXT,
    "imagePrompt" TEXT NOT NULL,
    "visualAnchor" TEXT NOT NULL,
    "voiceHint" TEXT,
    "referenceImageIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lockedAssetId" TEXT,
    "order" INTEGER NOT NULL,

    CONSTRAINT "Character_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoryObject" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "imagePrompt" TEXT NOT NULL,
    "visualAnchor" TEXT NOT NULL,
    "referenceImageIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lockedAssetId" TEXT,
    "order" INTEGER NOT NULL,

    CONSTRAINT "StoryObject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Scene" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "act" INTEGER,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "characterSlugs" TEXT[],
    "speakerSlug" TEXT,
    "objectSlugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "setting" TEXT NOT NULL,
    "settingSlug" TEXT,
    "voiceover" TEXT NOT NULL,
    "imagePrompt" TEXT NOT NULL,
    "motionPrompt" TEXT NOT NULL,
    "camera" TEXT,
    "shotType" TEXT,
    "mood" TEXT,
    "sfxHint" TEXT,
    "continuityNote" TEXT,
    "onScreenText" TEXT,
    "imageStatus" "AssetStatus" NOT NULL,
    "clipStatus" "AssetStatus" NOT NULL,
    "audioStatus" "AssetStatus" NOT NULL,
    "selectedImageId" TEXT,
    "selectedClipId" TEXT,
    "selectedAudioId" TEXT,

    CONSTRAINT "Scene_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SceneSubClip" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "motionPrompt" TEXT NOT NULL,
    "camera" TEXT NOT NULL,
    "imageSource" "SubClipImageSource" NOT NULL,
    "imagePrompt" TEXT,
    "imageStatus" "AssetStatus",
    "selectedImageId" TEXT,
    "clipStatus" "AssetStatus" NOT NULL,
    "selectedClipId" TEXT,

    CONSTRAINT "SceneSubClip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "sceneId" TEXT,
    "characterId" TEXT,
    "objectId" TEXT,
    "subClipId" TEXT,
    "kind" "AssetKind" NOT NULL,
    "source" "AssetSource" NOT NULL,
    "provider" TEXT,
    "credentialId" TEXT,
    "storageKey" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "durationSec" DOUBLE PRECISION,
    "inputHash" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "costUsd" DECIMAL(65,30),
    "version" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "sceneId" TEXT,
    "subClipId" TEXT,
    "type" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL,
    "provider" TEXT,
    "credentialId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobEvent" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "level" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB,

    CONSTRAINT "JobEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderCredential" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "secretEnc" BYTEA NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" "CredStatus" NOT NULL,
    "cooldownUntil" TIMESTAMP(3),
    "quotaResetAt" TIMESTAMP(3),
    "maxConcurrency" INTEGER NOT NULL DEFAULT 1,
    "inFlight" INTEGER NOT NULL DEFAULT 0,
    "dailyLimit" INTEGER,
    "usedToday" INTEGER NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "meta" JSONB,

    CONSTRAINT "ProviderCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageLedger" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "credentialId" TEXT,
    "provider" TEXT NOT NULL,
    "units" DOUBLE PRECISION NOT NULL,
    "unitType" TEXT NOT NULL,
    "costUsd" DECIMAL(65,30) NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageLedger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "StoryObject_projectId_slug_key" ON "StoryObject"("projectId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Scene_projectId_index_key" ON "Scene"("projectId", "index");

-- CreateIndex
CREATE UNIQUE INDEX "SceneSubClip_sceneId_order_key" ON "SceneSubClip"("sceneId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "Job_idempotencyKey_key" ON "Job"("idempotencyKey");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferenceImage" ADD CONSTRAINT "ReferenceImage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Character" ADD CONSTRAINT "Character_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryObject" ADD CONSTRAINT "StoryObject_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneSubClip" ADD CONSTRAINT "SceneSubClip_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobEvent" ADD CONSTRAINT "JobEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
