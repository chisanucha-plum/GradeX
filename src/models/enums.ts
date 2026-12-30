export const ScoreMode = {
  Deduct: 'deduct',
  Add: 'add',
  Set: 'set',
  None: 'none',
} as const;
export type ScoreMode = (typeof ScoreMode)[keyof typeof ScoreMode];

export const ScoringBase = {
  Max: 'max',
  Zero: 'zero',
} as const;
export type ScoringBase = (typeof ScoringBase)[keyof typeof ScoringBase];

export const CommentScope = {
  Global: 'global',
  Subject: 'subject',
  Assignment: 'assignment',
} as const;
export type CommentScope = (typeof CommentScope)[keyof typeof CommentScope];

export const CommentSeparator = {
  Newline: 'newline',
  Bullet: 'bullet',
  Comma: 'comma',
} as const;
export type CommentSeparator = (typeof CommentSeparator)[keyof typeof CommentSeparator];

export const CommentFillMode = {
  Append: 'append',
  Replace: 'replace',
} as const;
export type CommentFillMode = (typeof CommentFillMode)[keyof typeof CommentFillMode];

export const AiProviderType = {
  Gemini: 'gemini',
  Local: 'local',
  Mcp: 'mcp',
} as const;
export type AiProviderType = (typeof AiProviderType)[keyof typeof AiProviderType];

export const LocalApiFormat = {
  OpenAI: 'openai',
  Ollama: 'ollama',
} as const;
export type LocalApiFormat = (typeof LocalApiFormat)[keyof typeof LocalApiFormat];

export const AttachmentKind = {
  Image: 'image',
  Text: 'text',
  Document: 'document',
} as const;
export type AttachmentKind = (typeof AttachmentKind)[keyof typeof AttachmentKind];

export const GradingLogSource = {
  Manual: 'manual',
  Ai: 'ai',
  AutoLoop: 'auto-loop',
} as const;
export type GradingLogSource = (typeof GradingLogSource)[keyof typeof GradingLogSource];

export const ClassroomFileKind = {
  Drive: 'drive',
  GDoc: 'gdoc',
  GSheet: 'gsheet',
  GSlide: 'gslide',
} as const;
export type ClassroomFileKind = (typeof ClassroomFileKind)[keyof typeof ClassroomFileKind];
