export type ProcessingMode = 'auto' | 'fast' | 'slow';

export type AiAction =
  | 'structure'
  | 'table'
  | 'summarize_details'
  | 'fix_formatting';

export interface WebAppUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  photo_url?: string;
}

export interface UserPreferences {
  model: string;
  mode: ProcessingMode;
  updatedAt: string;
}

export interface DraftRecord {
  id: string;
  userId: number;
  sourceText: string;
  richHtml: string;
  isRtl: boolean;
  path: 'fast' | 'slow';
  model?: string;
  createdAt: string;
}

export interface RichValidationStats {
  valid: boolean;
  charCount: number;
  maxChars: number;
  blockCount: number;
  maxBlocks: number;
  maxTableColumns: number;
  maxAllowedTableColumns: number;
  maxNestingDepth: number;
  maxAllowedNestingDepth: number;
  warnings: string[];
  errors: string[];
}
