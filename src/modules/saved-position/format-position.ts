import { BookFormatType } from '../book/format/book-format-type.enum';
import { PortableLocation } from '../book/publication/epub-location';

export interface ChapterPosition {
  title: string;
  progression: number;
}

export interface FormatPosition {
  position: string;
  deviceName: string;
  percentage: number | null;
  location: PortableLocation | null;
  revision: string | null;
  updatedAt: string;
  formatId: string;
  chapter: ChapterPosition | null;
}

export type FormatPositions = Partial<Record<BookFormatType, FormatPosition>>;

export function chapterTitleKey(title: string): string {
  const normalized = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const withoutPrefix = normalized.replace(/^(?:(?:chapter|ch|part)\s+(?:\d+|[ivxlcdm]+)|\d+)\s+/u, '');
  return withoutPrefix || normalized;
}

export function uniqueChapterTitle(title: string, titles: string[]): boolean {
  const key = chapterTitleKey(title);
  return key.length > 0 && titles.filter((value) => chapterTitleKey(value) === key).length === 1;
}

export function inferPositionFormat(
  position: string,
  location?: PortableLocation | null,
  availableFormats: BookFormatType[] = [],
): BookFormatType | undefined {
  if (location) return BookFormatType.EPUB;
  if (position.startsWith('epubcfi(')) return BookFormatType.EPUB;
  let value: unknown;
  try {
    value = JSON.parse(position);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object' || !('type' in value)) return undefined;
  if (value.type === 'application/pdf') return BookFormatType.PDF;
  if (value.type === 'application/xhtml+xml' || value.type === 'text/html') return BookFormatType.EPUB;
  if (value.type === 'audio') {
    const audioFormats = availableFormats.filter(
      (format) => format === BookFormatType.M4B || format === BookFormatType.MP3,
    );
    return audioFormats.length === 1 ? audioFormats[0] : undefined;
  }
  return undefined;
}
