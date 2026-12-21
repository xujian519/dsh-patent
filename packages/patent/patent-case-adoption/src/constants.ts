/** Version of the adoption preview report layout and arithmetic rules. */
export const ADOPTION_SCANNER_VERSION = 1

/** Directory names excluded anywhere inside a scanned legacy root by default. */
export const DEFAULT_EXCLUDED_DIRECTORY_NAMES = [
  '_patent-case',
  '_索引',
  '_box_xfer',
  '99-临时文件夹',
  'venv',
  'node_modules',
  '__pycache__',
  'site-packages',
  'dist',
  'build',
  '_build',
  'tmp',
  'temp',
] as const

/** Top-level directory names excluded by default unless the caller scans that directory itself. */
export const DEFAULT_TOP_LEVEL_EXCLUDED_DIRECTORY_NAMES = ['data'] as const

/** System metadata files excluded by default; hidden files are excluded separately. */
export const DEFAULT_EXCLUDED_FILE_NAMES = ['.DS_Store', 'Thumbs.db', 'desktop.ini'] as const

/** Stable categories used to explain why a directory or file was excluded from adoption. */
export const ADOPTION_EXCLUSION_REASONS = [
  'hidden',
  'program-environment',
  'cache',
  'backup',
  'temporary',
  'active-case-package',
  'system-file',
  'symlink',
  'unreadable',
] as const
