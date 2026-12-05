import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SavedPositionEntity } from 'src/modules/saved-position/saved-position.entity';
import { acceptWebProgress, lockSyncUser, nextSyncRevision } from '../koreader/koreader-ordering';
import { EpubLocationService } from '../book/publication/epub-location.service';
import { PortableLocation } from '../book/publication/epub-location';
import { BookFormatType } from '../book/format/book-format-type.enum';
import { AudioChapter } from '../book/format/audio-chapter';
import { ChapterPosition, FormatPositions, inferPositionFormat, uniqueChapterTitle } from './format-position';
import { tenantScope } from 'src/common/utils/cloud';
import { EntityManager } from 'typeorm';

interface PositionFormat {
  id: string;
  format: BookFormatType;
  audio_chapters: AudioChapter[] | null;
}

@Injectable()
export class SavedPositionService {
  constructor(
    @InjectRepository(SavedPositionEntity)
    private readonly savedPositionsRepository: Repository<SavedPositionEntity>,
    private readonly locations: EpubLocationService,
  ) {}

  async findAllByUser(userId: string): Promise<SavedPositionEntity[]> {
    const rows = await this.savedPositionsRepository.find({
      where: { userId },
      order: { updatedAt: 'DESC' },
    });
    const compatible: SavedPositionEntity[] = [];
    for (const row of rows) compatible.push(await this.compatible(row));
    return compatible;
  }

  async findReadingBookIds(userId: string, ownerId?: string): Promise<string[]> {
    const rows: { book_id: string }[] = await this.savedPositionsRepository.manager.query(
      `SELECT reading.book_id FROM (
         SELECT book_id,updated_at FROM saved_position_entity WHERE user_id=$1
         UNION ALL
         SELECT book_id,updated_at FROM koreader_book_progress WHERE user_id=$1 AND percentage IS NOT NULL
       ) reading
       INNER JOIN book_entity b ON b.id=reading.book_id
       WHERE b.deleted_at IS NULL AND ($2::varchar IS NULL OR b.uploaded_by_user_id=$2)
       GROUP BY reading.book_id ORDER BY MAX(reading.updated_at) DESC,reading.book_id`,
      [userId, ownerId ?? null],
    );
    return rows.map((row) => row.book_id);
  }

  private async compatible(row: SavedPositionEntity): Promise<SavedPositionEntity> {
    const formatPositions = row.formatPositions ? { ...row.formatPositions } : row.formatPositions;
    const epub = formatPositions?.EPUB;
    if (epub?.location) {
      const location = await this.locations.compatible(
        this.savedPositionsRepository.manager,
        row.userId,
        row.bookId,
        epub.location,
      );
      formatPositions!.EPUB = { ...epub, location, chapter: location ? epub.chapter : null };
    }
    if (!row.location) return row.formatPositions ? { ...row, formatPositions } : row;
    return {
      ...row,
      ...(row.formatPositions ? { formatPositions } : {}),
      location: await this.locations.compatible(
        this.savedPositionsRepository.manager,
        row.userId,
        row.bookId,
        row.location,
      ),
    };
  }

  async findByBookAndUser(bookId: string, userId: string): Promise<SavedPositionEntity> {
    const savedPosition = await this.savedPositionsRepository.findOne({
      where: { bookId, userId },
    });

    if (!savedPosition) {
      throw new NotFoundException('Saved position not found');
    }

    return this.compatible(savedPosition);
  }

  async save(params: {
    bookId: string;
    userId: string;
    position: string;
    deviceName: string;
    percentage?: number | null;
    location?: PortableLocation;
    format?: BookFormatType;
    audioDuration?: number;
  }): Promise<SavedPositionEntity> {
    return this.savedPositionsRepository.manager.transaction(async (manager) => {
      await lockSyncUser(manager, params.userId);
      const repository = manager.getRepository(SavedPositionEntity);
      const location =
        params.location === undefined
          ? undefined
          : await this.locations.validate(manager, params.userId, params.bookId, params.location);
      if (params.format && location && params.format !== BookFormatType.EPUB) {
        throw new BadRequestException('Portable text locations require EPUB format');
      }
      let formatPositions: FormatPositions | undefined;
      if (params.format) {
        const formats = await manager.query<PositionFormat[]>(
          `SELECT f.id,f.format,f.audio_chapters FROM book_format_entity f JOIN book_entity b ON b.id=f.book_id
           WHERE f.book_id=$1 AND b.deleted_at IS NULL
           AND ($2::varchar IS NULL OR b.uploaded_by_user_id=$2) FOR SHARE OF b,f`,
          [params.bookId, tenantScope({ id: params.userId }) ?? null],
        );
        const selected = formats.find((format) => format.format === params.format);
        if (!selected || (location && selected.id !== location.formatId)) {
          throw new BadRequestException('Saved position format is not available for this book');
        }
        const previous = await repository.findOne({ where: { bookId: params.bookId, userId: params.userId } });
        formatPositions = { ...previous?.formatPositions };
        const previousFormat =
          previous?.format ??
          (previous &&
            inferPositionFormat(
              previous.position,
              previous.location,
              formats.map((format) => format.format),
            ));
        const previousDefinition = formats.find((format) => format.format === previousFormat);
        const snapshot = previousFormat ? formatPositions[previousFormat] : undefined;
        if (
          previous &&
          previousFormat &&
          previousDefinition &&
          (!snapshot || snapshot.position !== previous.position || snapshot.revision !== previous.revision)
        ) {
          formatPositions[previousFormat] = {
            position: previous.position,
            deviceName: previous.deviceName,
            percentage: previous.percentage,
            location: previous.location ?? null,
            revision: previous.revision ?? null,
            updatedAt: previous.updatedAt.toISOString(),
            formatId: previousDefinition.id,
            chapter: null,
          };
        }
        const chapter = await this.chapterPosition(manager, params, selected, location);
        formatPositions[params.format] = {
          position: params.position,
          deviceName: params.deviceName,
          percentage: params.percentage ?? null,
          location: location ?? null,
          revision: null,
          updatedAt: new Date().toISOString(),
          formatId: selected.id,
          chapter,
        };
      }
      const [epub] = await manager.query(`SELECT id FROM book_format_entity WHERE book_id=$1 AND format='EPUB'`, [
        params.bookId,
      ]);
      const revision = epub ? await acceptWebProgress(manager, { ...params, location }) : null;
      if (params.format && formatPositions?.[params.format]) formatPositions[params.format]!.revision = revision;
      await repository.save({
        bookId: params.bookId,
        userId: params.userId,
        position: params.position,
        deviceName: params.deviceName,
        percentage: params.percentage ?? null,
        location: location ?? null,
        revision,
        format: params.format ?? inferPositionFormat(params.position, location) ?? null,
        ...(params.format ? { formatPositions } : {}),
      });
      return (await repository.findOne({ where: { bookId: params.bookId, userId: params.userId } }))!;
    });
  }

  private async chapterPosition(
    manager: EntityManager,
    params: { userId: string; bookId: string; position: string; audioDuration?: number },
    format: PositionFormat,
    location?: PortableLocation,
  ): Promise<ChapterPosition | null> {
    if (format.format === BookFormatType.EPUB && location?.chapterId && location.chapterProgression !== undefined) {
      const map = await this.locations.map(manager, params.userId, params.bookId, format.id);
      const chapters = map.chapters.filter((chapter) => chapter.kind === 'chapter' && chapter.end > chapter.start);
      const chapter = chapters.find((item) => item.id === location.chapterId);
      return chapter &&
        uniqueChapterTitle(
          chapter.title,
          chapters.map((item) => item.title),
        )
        ? { title: chapter.title, progression: location.chapterProgression }
        : null;
    }
    if (format.format !== BookFormatType.M4B || params.audioDuration === undefined) return null;
    let position: unknown;
    try {
      position = JSON.parse(params.position);
    } catch {
      throw new BadRequestException('Invalid audiobook position');
    }
    if (
      !position ||
      typeof position !== 'object' ||
      !('type' in position) ||
      position.type !== 'audio' ||
      !('time' in position) ||
      typeof position.time !== 'number' ||
      !Number.isFinite(position.time) ||
      position.time < 0 ||
      !Number.isFinite(params.audioDuration) ||
      params.audioDuration <= 0 ||
      position.time > params.audioDuration
    )
      throw new BadRequestException('Invalid audiobook position or duration');
    const time = position.time;
    const chapters = (format.audio_chapters ?? [])
      .filter(
        (chapter) =>
          Number.isFinite(chapter.startTime) && chapter.startTime >= 0 && chapter.startTime < params.audioDuration!,
      )
      .sort((left, right) => left.startTime - right.startTime);
    if (new Set(chapters.map((chapter) => chapter.startTime)).size !== chapters.length) return null;
    const index = chapters.findLastIndex((chapter) => chapter.startTime <= time);
    const chapter = chapters[index];
    if (
      !chapter ||
      !uniqueChapterTitle(
        chapter.title,
        chapters.map((item) => item.title),
      )
    )
      return null;
    const end = chapters[index + 1]?.startTime ?? params.audioDuration;
    return { title: chapter.title, progression: (time - chapter.startTime) / (end - chapter.startTime) };
  }

  async delete(bookId: string, userId: string): Promise<void> {
    await this.savedPositionsRepository.manager.transaction(async (manager) => {
      await lockSyncUser(manager, userId);
      const result = await manager.getRepository(SavedPositionEntity).delete({ bookId, userId });
      if (result.affected === 0) {
        const [progress] = await manager.query<{ book_id: string }[]>(
          `SELECT book_id FROM koreader_book_progress WHERE user_id=$1 AND book_id=$2 AND percentage IS NOT NULL`,
          [userId, bookId],
        );
        if (!progress) throw new NotFoundException('Saved position not found');
      }
      const revision = await nextSyncRevision(manager, userId);
      await manager.query(
        `UPDATE koreader_book_progress SET percentage=NULL,native_progress=NULL,location=NULL,revision=$3,updated_at=clock_timestamp()
         WHERE user_id=$1 AND book_id=$2`,
        [userId, bookId, revision],
      );
    });
  }
}
