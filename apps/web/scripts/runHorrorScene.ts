// One-off orchestration script (not part of the product), generalizing
// runSingleScene.ts to a multi-scene story: no STORY_PLAN/SCENE_SCRIPT LLM
// call -- every scene's voiceover (verbatim/trimmed lines from the user's
// own horror story), imagePrompt and motionPrompt are hand-authored here --
// but every job still runs on the real BullMQ queues the real worker
// consumes, assembled into a real multi-scene EDL (plus one licensed
// horror ambient track), and rendered to a real landscape MP4 through the
// real RENDER job.
//
// Per scene: TTS first (edge-tts, Thiha voice), then as many ~10s Muse
// video sub-clips as the scene's REAL measured audio length needs (Muse
// first per sub-clip; falls back to a distinct FRESH image + the auto
// ladder per sub-clip on failure, never one shared scene image, to avoid
// the "one image looping" issue from the single-scene run).
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { prisma } from "@storyreel/db";
import { assembleEdl } from "@storyreel/core";
import type { Scene, Asset } from "@storyreel/core";
import type { EdlSceneInput } from "@storyreel/core/src/pipeline/assembleEdl";
import { createS3Client, s3Bucket } from "../src/lib/s3";
import { PutObjectCommand } from "@aws-sdk/client-s3";

const redis = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: null });
const s3 = createS3Client();

const MUSIC_FILE =
  "/private/tmp/claude-501/-Users-arkar-Documents-AIViWork/61dcbe88-fe4e-4dec-8a4d-0aa2cbf4c500/scratchpad/scene30s/horror_music_full.mp3";

const STYLE =
  "dark cinematic horror realism, desaturated cold blue-teal and sickly amber grade, heavy shadow, unstable flickering light, grainy 35mm film noise, quiet dread, landscape widescreen composition";

const MAX_CLIP_SEC = 5; // PROVIDER_CLIP_MAX_SEC (packages/core/src/pipeline/sceneTiming.ts) -- a system-wide ceiling for every sub-clip, enforced in videoClip.ts regardless of provider

interface SceneDef {
  settingSlug: string;
  voiceover: string;
  mood: string;
  sfxHint: string;
  cameras: { camera: string; motionPrompt: string }[];
}

const SCENES: SceneDef[] = [
  {
    settingSlug: "condo_rain_night",
    voiceover:
      "မိုးသည်းထန်စွာ ရွာသွန်းနေသော ရန်ကုန်မြို့၏ ညတစ်ည။ အထပ်မြင့် ကွန်ဒိုတိုက်ခန်း၏ ပြတင်းပေါက်မှန်များကို မိုးစက်များက တဖျောက်ဖျောက် ရိုက်ခတ်နေကြသည်။ အခန်းအတွင်း၌မူ လေအေးပေးစက်၏ တိုးညှင်းသော အသံနှင့် ကွန်ပျူတာ စခရင်မှ ထွက်ပေါ်နေသော အပြာနုရောင် အလင်းတန်းတို့ကသာ ကြီးစိုးထား၏။",
    mood: "quiet dread, isolation",
    sfxHint: "heavy rain on glass, faint AC hum",
    cameras: [
      { camera: "wide static", motionPrompt: "Wide static shot of a high-rise condo window at night, rain streaking down the glass, blue computer-screen light glowing faintly from inside" },
      { camera: "slow push", motionPrompt: "Slow push toward the rain-streaked window, blue light flickering across wet glass, dark room silhouette beyond" },
    ],
  },
  {
    settingSlug: "hsaing_desk",
    voiceover:
      "ကိုစိုင်းသည် မျက်လုံးများ နီရဲကျိန်းစပ်နေသည်အထိ ကွန်ပျူတာ ရှေ့တွင် ထိုင်နေသည်။ သူသည် အသိဉာဏ်တု (AI) နည်းပညာရှင် တစ်ဦးဖြစ်ပြီး၊ ယခု သူဖန်တီးနေသော ပရောဂျက်မှာ \"Re-Echo\" ဟု အမည်ပေးထားသည့် စနစ်တစ်ခု ဖြစ်သည်။ ကွယ်လွန်သွားသူများ၏ အသံ၊ ရုပ်သွင်နှင့် အမူအကျင့်များကို ဒေတာများမှတစ်ဆင့် ပြန်လည်စုစည်းပြီး သက်ရှိထင်ရှား ရှိနေသကဲ့သို့ စကားပြောဆိုနိုင်မည့် အစီအစဉ်ပင်။ သို့သော် သူ၏ ပရောဂျက်မှာ သိပ္ပံပညာ သက်သက်မျှသာ မဟုတ်။ သူ၏ နှလုံးသားထဲတွင် စွဲထင်နေသော ဒဏ်ရာဟောင်းတစ်ခုကို ကုစားရန် ကြိုးပမ်းမှုလည်း ဖြစ်သည်။",
    mood: "obsessive, grief-driven",
    sfxHint: "keyboard clicks, faint electronic hum",
    cameras: [
      { camera: "close", motionPrompt: "Close shot of a tired man with bloodshot eyes lit by blue monitor glow, typing at a computer in a dark room, the word Re-Echo faintly visible on screen" },
      { camera: "over-shoulder", motionPrompt: "Medium shot over his shoulder at a screen full of scrolling data and waveform visualizations, his tired silhouette in the foreground" },
      { camera: "slow zoom", motionPrompt: "Slow zoom on his haunted, exhausted face, the dim room pressing in around him" },
    ],
  },
  {
    settingSlug: "mae_thu_enters",
    voiceover:
      "\u201cစိုင်း... အရမ်းနောက်ကျနေပြီနော်။ မအိပ်သေးဘူးလား\u201d အခန်းတံခါးဝမှ နူးညံ့သော အသံလေး ထွက်ပေါ်လာသည်။ သူ၏ ဇနီး မေသူပင်။ မေသူသည် ညဝတ်အင်္ကျီ အဖြူရောင်လေးဖြင့် ကော်ဖီတစ်ခွက်ကို ကိုင်လျက် ဝင်လာသည်။",
    mood: "tender, domestic",
    sfxHint: "soft footsteps, faint hallway light hum",
    cameras: [
      { camera: "doorway", motionPrompt: "A woman in a white nightgown steps quietly into a dark doorway holding a cup of coffee, soft hallway light behind her silhouette" },
      { camera: "medium", motionPrompt: "Medium shot of the woman walking into the dim room, coffee cup in hand, her face calm and gentle" },
    ],
  },
  {
    settingSlug: "hsaing_reply_worry",
    voiceover:
      "\u201cပြီးတော့မှာပါ မေရယ်။ ဒီညတော့ စမ်းသပ်မှု အောင်မြင်မယ် ထင်တယ်\u201d ဟု ကိုစိုင်းက ကွန်ပျူတာ စခရင်မှ မျက်စိမခွာဘဲ ပြန်ဖြေလိုက်သည်။ \u201cရှင် သူ့ကို အရမ်းသတိရနေတာ ကျွန်မ သိပါတယ်။ ဒါပေမဲ့... သေဆုံးသွားတဲ့ လူတစ်ယောက်ကို ဒီလို ပြန်ခေါ်ဖို့ ကြိုးစားတာက မကောင်းဘူး ထင်တယ် စိုင်း\u201d",
    mood: "tense, worried",
    sfxHint: "silence, distant rain",
    cameras: [
      { camera: "close", motionPrompt: "The man at the computer, not turning his head, eyes fixed on the glowing screen, jaw tense" },
      { camera: "close reaction", motionPrompt: "Close on the woman's worried face in the doorway, dim light, a flicker of concern in her eyes" },
    ],
  },
  {
    settingSlug: "myat_noe_backstory",
    voiceover:
      "လွန်ခဲ့သော သုံးနှစ်က ကားမတော်တဆမှု တစ်ခုတွင် သူ၏ ငယ်ချစ်ဦးဖြစ်သူ မြတ်နိုး ဆုံးပါးသွားခဲ့သည်။ မေသူနှင့် လက်ထပ်ပြီးသည့်တိုင် မြတ်နိုး၏ ပုံရိပ်များက သူ၏ ဦးနှောက်ထဲမှ မထွက်ခွာနိုင်သေး။ \u201cမေ... နားလည်ပေးပါ။ ငါ သူ့ကို နောက်ဆုံးအနေနဲ့ တစ်ခေါက်လောက်ပဲ စကားပြောချင်ရုံပါ။ ငါ့ဘက်က နှုတ်မဆက်လိုက်ရတဲ့ အပြစ်စိတ်က ငါ့ကို ညတိုင်း နှိပ်စက်နေလို့ပါ\u201d",
    mood: "grief, guilt",
    sfxHint: "faint heartbeat, distant rain",
    cameras: [
      { camera: "insert", motionPrompt: "A faded photograph of a young woman lying on the desk beside the keyboard, its edges worn, dim blue light falling across it" },
      { camera: "close", motionPrompt: "Close on the man's pained face, tears welling, lit only by the cold glow of the monitor" },
    ],
  },
  {
    settingSlug: "system_ready",
    voiceover:
      "မေသူက ဘာမျှ ဆက်မပြောတော့ဘဲ အခန်းထဲမှ တိတ်တဆိတ် ပြန်ထွက်သွားသည်။ တစ်နာရီခန့် အကြာတွင်... ကွန်ပျူတာ စခရင်ပေါ်ရှိ ဒေတာလိုင်းများ ရုတ်တရက် တုန်ခါသွားပြီး \u201cSystem Ready\u201d ဟူသော စာတန်းလေး ပေါ်လာသည်။ ကိုစိုင်း၏ ရင်ခုန်သံများ မြန်ဆန်လာသည်။ သူက တုန်ယင်နေသော လက်များဖြင့် မိုက်ခရိုဖုန်းကို ဖွင့်လိုက်၏။ \u201cမြတ်နိုး... မင်း ငါ့ကို ကြားလား\u201d",
    mood: "mounting tension",
    sfxHint: "electronic chime, rising synth drone",
    cameras: [
      { camera: "door closing", motionPrompt: "The bedroom door closing quietly, hallway light narrowing to nothing" },
      { camera: "screen insert", motionPrompt: "Extreme close-up on a computer screen as data lines surge and the words System Ready flash in cold blue light" },
      { camera: "hand insert", motionPrompt: "The man's trembling hand reaching for a microphone, close and tense" },
    ],
  },
  {
    settingSlug: "ghost_voice_responds",
    voiceover:
      "စက္ကန့်အနည်းငယ်မျှ တိတ်ဆိတ်သွားပြီးနောက်၊ စပီကာမှ အေးစက်စက် လေတိုးသံလိုလို အသံတစ်ခု ထွက်ပေါ်လာသည်။ ထို့နောက်... \u201cစိုင်း... မင်း ငါ့ကို တကယ်ပဲ ခေါ်လိုက်တာလား\u201d ကိုစိုင်း မျက်ရည်များ ဝဲတက်လာသည်။ မြတ်နိုး၏ အသံ။ အတိအကျပင်။",
    mood: "eerie, emotional",
    sfxHint: "cold static whisper, faint wind",
    cameras: [
      { camera: "speaker insert", motionPrompt: "A speaker grille in close-up, faint static and a ghostly blue waveform pulsing in the dark" },
      { camera: "close", motionPrompt: "The man's face, tears welling in his eyes as he listens, lit by the cold monitor glow" },
    ],
  },
  {
    settingSlug: "apology_question",
    voiceover:
      "\u201cဟုတ်တယ် မြတ်နိုး။ ငါ မင်းကို အရမ်းသတိရတယ်။ ငါ့ကို ခွင့်လွှတ်ပါနော်။ အဲဒီနေ့က ငါ ကားမောင်းတာ မဆင်ခြင်မိလို့...\u201d \u201cအဲဒီအတွက် စိတ်မကောင်း မဖြစ်ပါနဲ့ စိုင်း။ ဒါပေမဲ့... မင်းဆီကနေ ငါ တစ်ခု မေးချင်တယ်\u201d \u201cမေးပါ မြတ်နိုး၊ ဘာမဆို မေးပါ\u201d",
    mood: "sorrowful, uneasy anticipation",
    sfxHint: "soft crying breath, electronic hum",
    cameras: [
      { camera: "close", motionPrompt: "Close on the man's face, eyes shut, speaking through tears into the microphone" },
      { camera: "slow push", motionPrompt: "A slow push into the dark computer screen, its blue glow the only light in the room" },
    ],
  },
  {
    settingSlug: "chilling_question",
    voiceover:
      "\u201cမင်းရဲ့ အခု AI စနစ်ထဲကို... ငါ့ရဲ့ ဒေတာတွေပဲ ထည့်ထားတာ မဟုတ်ဘူးလား\u201d ကိုစိုင်း မျက်မှောင်ကြုတ်သွားသည်။ \u201cဟုတ်တယ်လေ။ ဘာဖြစ်လို့လဲ မြတ်နိုး\u201d \u201cဒါဆို... ငါ့ဘေးနားမှာ ရပ်ပြီး မင်းကို စိုက်ကြည့်နေတဲ့... မေသူ့ရဲ့ ဒေတာတွေက ဘယ်က ရောက်နေတာလဲ\u201d",
    mood: "dawning horror",
    sfxHint: "sudden silence, low drone",
    cameras: [
      { camera: "close", motionPrompt: "The man's confused, uneasy frown lit by flickering blue light" },
      { camera: "slow pan", motionPrompt: "A slow pan across the dark empty room behind him, shadows pooling in the corners, as if something unseen were standing there" },
    ],
  },
  {
    settingSlug: "screen_corrupts_mae_thu_face",
    voiceover:
      "ကိုစိုင်း တစ်ကိုယ်လုံး ရေခဲတုံးနှင့် အပက်ခံလိုက်ရသကဲ့သို့ အေးစက်သွားသည်။ စခရင်ပေါ်ရှိ မြတ်နိုး၏ ပုံရိပ်မှာ ရုတ်တရက် ပျက်ပြယ်သွားပြီး အမည်းရောင် ဖြစ်သွား၏။ ချက်ချင်းဆိုသလိုပင် စခရင်ပေါ်တွင် အမျိုးသမီးတစ်ဦး၏ မျက်နှာ ရိပ်ခနဲ ပေါ်လာသည်။ သို့သော် ထိုမျက်နှာမှာ မြတ်နိုး မဟုတ်။ မေသူ ဖြစ်နေသည်။ ထို့ထက် ပို၍ ကြောက်မက်ဖွယ်ရာ ကောင်းသည်မှာ... စခရင်ထဲမှ မေသူ၏ မျက်နှာမှာ ပြုံးရွှင်နေသော်လည်း၊ သူမ၏ လည်ပင်းတွင် နက်ရှိုင်းသော ဓားဒဏ်ရာကြီးတစ်ခု ရှိနေပြီး သွေးများ တစက်စက် ကျနေခြင်းပင်။",
    mood: "sudden visceral horror",
    sfxHint: "digital glitch noise, sharp sting",
    cameras: [
      { camera: "glitch insert", motionPrompt: "A computer screen glitching violently, black digital noise tearing across a frozen video frame" },
      { camera: "reveal", motionPrompt: "A pale woman's smiling face flickering into view on the dark screen, static distortion around the edges" },
      { camera: "extreme close-up", motionPrompt: "Extreme close-up on the screen, a deep bloody knife wound across her throat, dark blood trickling, her smile unmoving" },
    ],
  },
  {
    settingSlug: "hsaing_falls",
    voiceover:
      "\u201cစိုင်း... ရှင် ကျွန်မကို ဘာလို့ မေ့ထားတာလဲ\u201d ကိုစိုင်း အလန့်တကြားဖြင့် ကုလားထိုင်မှ နောက်သို့ လဲကျသွားသည်။ \u201cမေ... မေသူ... ဒါ... ဒါ ဘာဖြစ်တာလဲ\u201d",
    mood: "panic",
    sfxHint: "chair crashing, gasp",
    cameras: [
      { camera: "wide", motionPrompt: "The man recoiling in terror, his chair tipping backward into darkness" },
    ],
  },
  {
    settingSlug: "phone_call_reveal",
    voiceover:
      "ထိုအချိန်တွင် သူ၏ ဖုန်းမှ မက်ဆေ့ချ် ဝင်သံ မြည်လာသည်။ ကိုစိုင်းသည် တုန်ယင်နေသော လက်များဖြင့် ဖုန်းကို ကောက်ယူကြည့်လိုက်ရာ၊ ရန်ကုန်ဆေးရုံကြီးမှ သူ၏ မိတ်ဆွေ ဆရာဝန် ဒေါက်တာအောင်ကျော်ထံမှ ဖြစ်နေသည်။ \u201cကိုစိုင်း... မင်း ဘယ်ရောက်နေလဲ။ မင်းရဲ့ ဇနီး မေသူ အလောင်းကို ရဲတွေ အခုပဲ မင်းရဲ့ ကွန်ဒိုအောက်ထပ်က ကားပါကင်မှာ ရှာတွေ့ထားတယ်။ လည်ပင်းကို ဓားနဲ့ လှီးထားတဲ့ ဒဏ်ရာနဲ့... သေဆုံးနေတာ သုံးရက်လောက် ရှိပြီလို့ ခန့်မှန်းရတယ်!\u201d",
    mood: "shock",
    sfxHint: "phone ringtone, trembling breath",
    cameras: [
      { camera: "phone insert", motionPrompt: "A phone screen lighting up in a trembling hand, an incoming call glowing in the dark" },
      { camera: "close", motionPrompt: "Close on the man's horrified face as he listens, phone pressed to his ear, cold sweat on his brow" },
    ],
  },
  {
    settingSlug: "coffee_cup_horror",
    voiceover:
      "ဖုန်းက ကိုစိုင်း၏ လက်ထဲမှ လွတ်ကျသွားသည်။ သူ၏ ဦးနှောက်ထဲတွင် မီးပွင့်မတတ် ရှုပ်ထွေးသွား၏။ သုံးရက်... ဟုတ်လား။ ဒါဆို... လွန်ခဲ့တဲ့ ဆယ်မိနစ်က ငါ့ကို ကော်ဖီလာပေးတဲ့ မေသူက ဘယ်သူလဲ။ ကိုစိုင်းသည် စားပွဲပေါ်သို့ ဖြည်းညှင်းစွာ မော့ကြည့်လိုက်သည်။ မေသူ လာချပေးသွားသော ကော်ဖီခွက်... ထိုခွက်ထဲတွင် ကော်ဖီများ မရှိ။ အနက်ရောင် ရွှံ့ညွှန်များနှင့် ပိုးလောက်လန်းများ ပြည့်နှက်နေပြီး၊ မီးလောင်ထားသည့် လက်သည်းခွံ အကျိုးအပဲ့များ ပေါလောပေါ်နေသည်။",
    mood: "nauseating dread",
    sfxHint: "phone clatter, wet squelch",
    cameras: [
      { camera: "phone drop", motionPrompt: "A phone clattering to the floor in slow motion, screen cracking in the dim light" },
      { camera: "cup insert", motionPrompt: "A coffee cup sitting on a desk in dim blue light, slowly coming into focus" },
      { camera: "extreme close-up", motionPrompt: "Extreme close-up inside a coffee cup: black rotting sludge, writhing maggots, and a burnt broken fingernail fragment floating on top" },
    ],
  },
  {
    settingSlug: "voices_merge",
    voiceover:
      "ထို့နောက်... သူ၏ ကွန်ပျူတာ စပီကာမှ မေသူ၏ အသံနှင့် မြတ်နိုး၏ အသံတို့ ရောယှက်ထွက်ပေါ်လာ၏။ သို့သော် အသံမှာ အခန်းတံခါးဝဘက်ဆီမှ လာနေသကဲ့သို့...။ \u201cစိုင်း... ရှင် ဖန်တီးလိုက်တဲ့ AI က... ကျွန်မတို့ နှစ်ယောက်လုံးကို ချိတ်ဆက်ပေးလိုက်ပြီ...\u201d",
    mood: "dread, dawning doom",
    sfxHint: "overlapping whispers, cold draft",
    cameras: [
      { camera: "speaker glow", motionPrompt: "A dark computer speaker glowing faintly blue, as if the sound itself were visible in the air" },
      { camera: "slow pan", motionPrompt: "A slow pan toward a bedroom doorway, dark and empty, a cold draft seeming to stir the shadows" },
    ],
  },
  {
    settingSlug: "final_reveal_blackout",
    voiceover:
      "ကိုစိုင်း နောက်သို့ လှည့်ကြည့်လိုက်စဉ်မှာပင်၊ အခန်းတံခါးဝ၌ ညဝတ်အင်္ကျီ အဖြူရောင်လေးဖြင့် ရပ်နေသော မေသူကို တွေ့လိုက်ရသည်။ သို့သော် ယခုတစ်ကြိမ်တွင်တော့ သူမ၏ မျက်နှာမှာ စခရင်ထဲကအတိုင်း လည်ပင်းမှ သွေးများ စီးကျနေပြီး... သူမ၏ ပခုံးပေါ်တွင်မူ ခန္ဓာကိုယ် တစ်ဝက်သာ ရှိသော မြတ်နိုး၏ ဝိညာဉ်က ကပ်ပါလာလျက်...။ အခန်းမီးများ ရုတ်တရက် မှောင်အတိ ကျသွားတော့သည်။ ကွန်ပျူတာ စခရင်ပေါ်တွင်မူ အပြာနုရောင် အလင်းတန်းနှင့်အတူ စာတန်းတစ်ခု ပေါ်လာခဲ့သည်။ \u201cData Upload Complete: 3 Souls Connected.\u201d",
    mood: "climactic terror",
    sfxHint: "lights cutting out, low drone sting",
    cameras: [
      { camera: "doorway reveal", motionPrompt: "A pale woman in a white nightgown standing silently in a dark doorway, blood running down her throat, her face expressionless" },
      { camera: "wide reveal", motionPrompt: "Wide shot: a translucent half-formed female spirit clinging to her shoulder, both figures faintly glowing blue in the pitch-black room" },
      { camera: "blackout text", motionPrompt: "The room plunging into total darkness, only a cold blue computer screen glowing, text fading in that reads Data Upload Complete: 3 Souls Connected" },
    ],
  },
];

function getQueue(name: string) {
  return new Queue(name, { connection: redis });
}

async function waitForJob(jobId: string, label: string, timeoutMs = 20 * 60_000): Promise<"SUCCEEDED" | "FAILED"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new Error(`job ${jobId} (${label}) vanished`);
    if (job.status === "SUCCEEDED" || job.status === "FAILED") {
      console.log(`[job] ${label} -> ${job.status}${job.errorMessage ? ` (${job.errorCode}: ${job.errorMessage})` : ""}`);
      return job.status;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`job ${jobId} (${label}) timed out`);
}

async function main() {
  const user = await prisma.user.findUnique({ where: { email: "user@storyreel.dev" } });
  if (!user) throw new Error("seeded user@storyreel.dev not found -- run `pnpm seed` first");

  const projectId = randomUUID();
  await prisma.project.create({
    data: {
      id: projectId,
      userId: user.id,
      title: "Screen Light and the Soul -- horror short",
      status: "SCENES_READY",
      layout: "LANDSCAPE",
      style: STYLE,
      targetSeconds: 240,
      genre: "psychological horror",
      audience: "general",
      tone: "dread, tragic, unsettling",
      brief: "A grieving AI engineer resurrects his dead girlfriend's voice through an AI project, only to realize his own wife has been dead for days -- both souls now bound into his system.",
      language: "my-MM",
      voiceId: "my-MM-ThihaNeural",
      ttsEngine: "edge",
      imageProvider: "auto",
      motionProvider: "muse",
    },
  });
  console.log(`[setup] project ${projectId}`);

  const ttsQueue = getQueue("tts");
  const videoQueue = getQueue("video");
  const sceneImageQueue = getQueue("scene-image");

  const sceneIds: string[] = [];
  for (let i = 0; i < SCENES.length; i++) {
    const def = SCENES[i]!;
    const id = randomUUID();
    sceneIds.push(id);
    await prisma.scene.create({
      data: {
        id,
        projectId,
        index: i,
        durationSec: 10, // placeholder; corrected once the real TTS length is known
        characterSlugs: [],
        objectSlugs: [],
        setting: def.settingSlug.replace(/_/g, " "),
        settingSlug: def.settingSlug,
        voiceover: def.voiceover,
        imagePrompt: `${def.cameras[0]!.motionPrompt}, ${STYLE}`,
        motionPrompt: def.cameras[0]!.motionPrompt,
        shotType: "medium",
        mood: def.mood,
        sfxHint: def.sfxHint,
        imageStatus: "PENDING",
        clipStatus: "PENDING",
        audioStatus: "PENDING",
      },
    });
  }
  console.log(`[setup] ${sceneIds.length} scenes`);

  // --- Phase 1: TTS for every scene, in parallel ---
  const ttsJobIdByScene = new Map<string, string>();
  for (const sceneId of sceneIds) {
    const jobId = randomUUID();
    ttsJobIdByScene.set(sceneId, jobId);
    await prisma.job.create({ data: { id: jobId, projectId, sceneId, type: "TTS", status: "QUEUED", maxAttempts: 4, idempotencyKey: `TTS:${sceneId}` } });
    await ttsQueue.add("tts-job", { jobId, projectId, sceneId });
  }
  const ttsStatuses = await Promise.all(
    sceneIds.map((sceneId, i) => waitForJob(ttsJobIdByScene.get(sceneId)!, `TTS scene ${i}`)),
  );
  if (ttsStatuses.some((s) => s === "FAILED")) throw new Error("One or more TTS jobs failed");

  // --- Phase 2: build sub-clips per scene from the REAL measured audio length ---
  const subClipIdsByScene = new Map<string, string[]>();
  for (let i = 0; i < sceneIds.length; i++) {
    const sceneId = sceneIds[i]!;
    const def = SCENES[i]!;
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
    const audioAsset = await prisma.asset.findFirstOrThrow({ where: { id: scene.selectedAudioId ?? undefined } });
    const audioDurationSec = audioAsset.durationSec ?? 5;
    const neededSec = audioDurationSec + 0.5;
    // Keep every clip at/under the verified-safe 10s ceiling -- cycle
    // through the scene's camera list rather than capping clip count to it.
    const clipCount = Math.max(1, Math.ceil(neededSec / MAX_CLIP_SEC));
    // Flat MAX_CLIP_SEC per clip (a whole number, at/under the system's
    // PROVIDER_CLIP_MAX_SEC ceiling) -- matches the pattern already proven
    // to work end-to-end in the single-scene run.
    const perClipSec = MAX_CLIP_SEC;

    const subClipIds: string[] = [];
    for (let c = 0; c < clipCount; c++) {
      const cam = def.cameras[c % def.cameras.length]!;
      const id = randomUUID();
      subClipIds.push(id);
      await prisma.sceneSubClip.create({
        data: {
          id,
          sceneId,
          order: c,
          durationSec: perClipSec,
          motionPrompt: cam.motionPrompt,
          camera: cam.camera,
          imagePrompt: `${cam.motionPrompt}, ${STYLE}`,
          imageSource: "MUSE_DIRECT",
          clipStatus: "PENDING",
        },
      });
    }
    subClipIdsByScene.set(sceneId, subClipIds);
    await prisma.scene.update({ where: { id: sceneId }, data: { durationSec: clipCount * perClipSec } });
    console.log(`[scene ${i}] audio=${audioDurationSec.toFixed(1)}s -> ${clipCount} clip(s) x ${perClipSec}s`);
  }

  // --- Phase 3: video clips, Muse first, per sub-clip ---
  const allSubClipIds = [...subClipIdsByScene.values()].flat();
  const sceneBySubClip = new Map<string, string>();
  for (const [sceneId, ids] of subClipIdsByScene) for (const id of ids) sceneBySubClip.set(id, sceneId);

  const clipJobIdBySubClip = new Map<string, string>();
  for (const subClipId of allSubClipIds) {
    const jobId = randomUUID();
    clipJobIdBySubClip.set(subClipId, jobId);
    const sceneId = sceneBySubClip.get(subClipId)!;
    await prisma.job.create({ data: { id: jobId, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}` } });
    await videoQueue.add("video-job", { jobId, projectId, sceneId, subClipId });
  }
  const clipStatuses = await Promise.all(
    allSubClipIds.map((subClipId, i) => waitForJob(clipJobIdBySubClip.get(subClipId)!, `clip ${i}/${allSubClipIds.length} (muse)`)),
  );
  const failedSubClipIds = allSubClipIds.filter((_, i) => clipStatuses[i] === "FAILED");

  if (failedSubClipIds.length > 0) {
    console.log(`[fallback] ${failedSubClipIds.length}/${allSubClipIds.length} Muse clip(s) failed -- generating a distinct image per failed sub-clip and retrying via the auto ladder`);
    await prisma.sceneSubClip.updateMany({ where: { id: { in: failedSubClipIds } }, data: { imageSource: "FRESH" } });
    for (const subClipId of failedSubClipIds) {
      const sceneId = sceneBySubClip.get(subClipId)!;
      const imgJobId = randomUUID();
      await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { imageStatus: "QUEUED" } });
      await prisma.job.create({ data: { id: imgJobId, projectId, sceneId, subClipId, type: "SCENE_IMAGE", status: "QUEUED", maxAttempts: 4, idempotencyKey: `SCENE_IMAGE:${subClipId}` } });
      await sceneImageQueue.add("scene-image-job", { jobId: imgJobId, projectId, sceneId, subClipId });
      const imgStatus = await waitForJob(imgJobId, `sub-clip image (fallback) ${subClipId}`);
      if (imgStatus === "FAILED") throw new Error(`Fallback per-sub-clip image generation failed for ${subClipId}`);
    }
    await prisma.project.update({ where: { id: projectId }, data: { motionProvider: "auto" } });

    const retryJobIdBySubClip = new Map<string, string>();
    for (const subClipId of failedSubClipIds) {
      const sceneId = sceneBySubClip.get(subClipId)!;
      const jobId = randomUUID();
      retryJobIdBySubClip.set(subClipId, jobId);
      await prisma.job.create({ data: { id: jobId, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}:${randomUUID()}` } });
      await videoQueue.add("video-job", { jobId, projectId, sceneId, subClipId, forceRegenerate: true });
    }
    const retryStatuses = await Promise.all(
      failedSubClipIds.map((subClipId, i) => waitForJob(retryJobIdBySubClip.get(subClipId)!, `clip retry ${i} (auto ladder)`)),
    );
    if (retryStatuses.some((s) => s === "FAILED")) {
      throw new Error("One or more clips failed on both Muse and the auto-ladder fallback (Ken Burns included)");
    }
  }

  // --- Upload the licensed horror ambient track as a project MUSIC asset ---
  const musicKey = `projects/${projectId}/music-uploads/${randomUUID()}-the-last-bioform.mp3`;
  const musicBytes = readFileSync(MUSIC_FILE);
  await s3.send(new PutObjectCommand({ Bucket: s3Bucket(), Key: musicKey, Body: musicBytes, ContentType: "audio/mpeg" }));
  const musicAsset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      sceneId: null,
      kind: "MUSIC",
      source: "MANUAL_UPLOAD",
      storageKey: musicKey,
      mime: "audio/mpeg",
      inputHash: createHash("sha256").update(musicKey).digest("hex"),
      params: { title: "The Last Bioform", artist: "DarkBob", source: "archive.org", license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" },
      version: 1,
    },
  });
  console.log(`[music] uploaded as Asset ${musicAsset.id}`);

  // --- Assemble the EDL, then attach the music track ---
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const [sceneRows, assetRows] = await Promise.all([
    prisma.scene.findMany({ where: { projectId }, include: { subClips: { select: { order: true, selectedClipId: true }, orderBy: { order: "asc" } } } }),
    prisma.asset.findMany({ where: { projectId } }),
  ]);
  const scenes: EdlSceneInput[] = sceneRows.map((s) => ({ ...s, act: s.act ?? 0, shotType: (s.shotType ?? "medium") as Scene["shotType"], mood: s.mood ?? "" }));
  const assets: Asset[] = assetRows.map((a) => ({ ...a, params: a.params as Asset["params"], costUsd: a.costUsd == null ? null : Number(a.costUsd) }));
  const { edl, warnings } = assembleEdl({ layout: project.layout }, scenes, assets);
  if (warnings.length > 0) console.log("[edl] warnings:", warnings);

  const totalSec = edl.tracks.video.length > 0 ? Math.max(...edl.tracks.video.map((c) => c.start + (c.out - c.in) / c.speed)) : 0;
  console.log(`[edl] total video length ~${totalSec.toFixed(1)}s`);
  edl.tracks.music.push({ id: randomUUID(), assetId: musicAsset.id, start: 0, end: totalSec, gainDb: -16, duckUnderVoice: true });

  await prisma.project.update({ where: { id: projectId, version: project.version }, data: { edl, version: { increment: 1 } } });
  console.log("[edl] assembled with horror ambient music track attached");

  // --- Render ---
  const renderQueue = getQueue("render");
  const renderJobId = randomUUID();
  await prisma.job.create({ data: { id: renderJobId, projectId, type: "RENDER", status: "QUEUED", maxAttempts: 4, idempotencyKey: `RENDER:${projectId}` } });
  await renderQueue.add("render-job", { jobId: renderJobId, projectId, options: { includeMusic: true } });
  const renderStatus = await waitForJob(renderJobId, "RENDER", 30 * 60_000);
  if (renderStatus === "FAILED") throw new Error("Render job failed");

  const renderAsset = await prisma.asset.findFirstOrThrow({ where: { projectId, kind: "RENDER", inputHash: renderJobId } });
  console.log(`[done] projectId=${projectId} renderAssetId=${renderAsset.id} storageKey=${renderAsset.storageKey}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });
