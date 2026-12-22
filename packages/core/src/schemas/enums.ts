import { z } from "zod";

// Mirrors the enums in packages/db/prisma/schema.prisma, which transcribe
// ARCHITECTURE.md §5 verbatim.

export const roleSchema = z.enum(["USER", "ADMIN"]);
export type Role = z.infer<typeof roleSchema>;

export const projectStatusSchema = z.enum([
  "DRAFT",
  "STORY_READY",
  "CHARACTERS_READY",
  "SCENES_READY",
  "GENERATING",
  "EDITING",
  "EXPORTED",
  "FAILED",
]);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

export const layoutSchema = z.enum(["LANDSCAPE", "PORTRAIT", "SQUARE"]);
export type Layout = z.infer<typeof layoutSchema>;

export const creationModeSchema = z.enum(["AI_GENERATED", "ADAPTATION"]);
export type CreationMode = z.infer<typeof creationModeSchema>;

export const projectStyleModeSchema = z.enum(["REALISTIC", "CARTOON", "CUSTOM"]);
export type ProjectStyleMode = z.infer<typeof projectStyleModeSchema>;

export const refTagSchema = z.enum(["CHARACTER", "STYLE", "SETTING", "OTHER"]);
export type RefTag = z.infer<typeof refTagSchema>;

export const assetStatusSchema = z.enum([
  "PENDING",
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "BLOCKED",
  "STALE",
  "MANUAL",
]);
export type AssetStatus = z.infer<typeof assetStatusSchema>;

export const assetKindSchema = z.enum([
  "REFERENCE",
  "CHARACTER_IMAGE",
  "SCENE_IMAGE",
  "SCENE_IMAGE_PROCESSED",
  "CLIP",
  "AUDIO",
  "SUBTITLE",
  "MUSIC",
  "UPLOAD",
  "RENDER",
  "ZIP",
  "OBJECT_IMAGE",
]);
export type AssetKind = z.infer<typeof assetKindSchema>;

export const assetSourceSchema = z.enum(["GENERATED", "MANUAL_UPLOAD", "FALLBACK"]);
export type AssetSource = z.infer<typeof assetSourceSchema>;

export const jobTypeSchema = z.enum([
  "STORY_PLAN",
  "CHARACTER_IMAGE",
  "SCENE_SCRIPT",
  "SCENE_IMAGE",
  "VIDEO_CLIP",
  "TTS",
  "FIT_CHECK",
  "RENDER",
  "ZIP",
  "OBJECT_IMAGE",
]);
export type JobType = z.infer<typeof jobTypeSchema>;

export const jobStatusSchema = z.enum([
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "WAITING_CREDENTIAL",
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const credStatusSchema = z.enum([
  "HEALTHY",
  "COOLDOWN",
  "QUOTA_EXHAUSTED",
  "INVALID",
  "DISABLED",
]);
export type CredStatus = z.infer<typeof credStatusSchema>;
