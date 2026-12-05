import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { mockSavedPosition } from 'test/mocks/savedPositionMocks';
import { SavedPositionService } from 'src/modules/saved-position/saved-position.service';
import { SavedPositionEntity } from 'src/modules/saved-position/saved-position.entity';
import { EpubLocationService } from 'src/modules/book/publication/epub-location.service';
import Mocked = jest.Mocked;
import { BookFormatType } from 'src/modules/book/format/book-format-type.enum';
import { PortableLocation } from 'src/modules/book/publication/epub-location';
import { FormatPosition } from 'src/modules/saved-position/format-position';

describe('SavedPositionService.save', () => {
  const saveRequest = {
    bookId: mockSavedPosition.bookId,
    userId: mockSavedPosition.userId,
    position: mockSavedPosition.position,
    deviceName: mockSavedPosition.deviceName,
    percentage: mockSavedPosition.percentage,
  };
  let service: SavedPositionService;
  let repository: Mocked<Repository<SavedPositionEntity>>;
  let query: jest.Mock;
  let locations: { validate: jest.Mock; compatible: jest.Mock; map: jest.Mock };

  beforeEach(async () => {
    query = jest.fn((sql: string) =>
      Promise.resolve(
        sql.includes('SET revision=revision+1') ? [[{ revision: '1' }], 1] : [{ revision: '1', id: 'epub-format' }],
      ),
    );
    const manager = {
      transaction: jest.fn((work: (value: unknown) => Promise<unknown>) => work(manager)),
      getRepository: () => repository,
      query,
    };
    locations = { validate: jest.fn(), compatible: jest.fn(), map: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SavedPositionService,
        { provide: EpubLocationService, useValue: locations },
        {
          provide: getRepositoryToken(SavedPositionEntity),
          useValue: {
            manager,
            save: jest.fn(),
            findOne: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<SavedPositionService>(SavedPositionService);
    repository = module.get(getRepositoryToken(SavedPositionEntity));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('Successfully saves a position with percentage', async () => {
    repository.save.mockResolvedValueOnce(mockSavedPosition);
    repository.findOne.mockResolvedValueOnce(mockSavedPosition);

    const result = await service.save({
      bookId: mockSavedPosition.bookId,
      userId: mockSavedPosition.userId,
      position: mockSavedPosition.position,
      deviceName: mockSavedPosition.deviceName,
      percentage: 0.42,
    });

    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(repository.save).toHaveBeenCalledWith({
      bookId: mockSavedPosition.bookId,
      userId: mockSavedPosition.userId,
      position: mockSavedPosition.position,
      deviceName: mockSavedPosition.deviceName,
      percentage: 0.42,
      location: null,
      revision: '1',
      format: BookFormatType.EPUB,
    });
    expect(result).toEqual(mockSavedPosition);
    expect(query.mock.calls.some(([sql]) => sql.includes('FOR UPDATE'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes("VALUES($1,$2,$3,'web'"))).toBe(true);
  });

  test.each(['resource', 'duplicate'])('does not synchronize an EPUB %s chapter coordinate', async (kind) => {
    const location: PortableLocation = {
      version: 1,
      formatId: 'epub-format',
      contentHash: 'hash',
      mapFingerprint: 'map',
      href: 'door.xhtml',
      resourceProgression: 0.5,
      chapterId: 'door',
      chapterProgression: 0.5,
      basis: 'text',
    };
    query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('SELECT f.id')
          ? [{ id: 'epub-format', format: BookFormatType.EPUB }]
          : sql.includes('SET revision=revision+1')
            ? [[{ revision: '1' }], 1]
            : [{ id: 'epub-format', revision: '1' }],
      ),
    );
    locations.validate.mockResolvedValue(location);
    locations.map.mockResolvedValue({
      chapters: [
        { id: 'door', title: 'The Door', kind: kind === 'resource' ? 'resource' : 'chapter', start: 0, end: 100 },
        { id: 'other', title: 'Chapter II: The Door', kind: 'chapter', start: 100, end: 200 },
      ],
    });
    repository.findOne.mockResolvedValue(mockSavedPosition);
    await service.save({ ...saveRequest, format: BookFormatType.EPUB, location });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        formatPositions: expect.objectContaining({ EPUB: expect.objectContaining({ chapter: null }) }),
      }),
    );
  });

  test('Successfully saves a position without percentage (backwards compatibility)', async () => {
    const savedPositionWithoutPercentage = { ...mockSavedPosition, percentage: null };
    repository.save.mockResolvedValueOnce(savedPositionWithoutPercentage);
    repository.findOne.mockResolvedValueOnce(savedPositionWithoutPercentage);

    const result = await service.save({
      bookId: mockSavedPosition.bookId,
      userId: mockSavedPosition.userId,
      position: mockSavedPosition.position,
      deviceName: mockSavedPosition.deviceName,
    });

    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(result.percentage).toBeNull();
  });

  test('preserves ordinary PDF/audio positions when no EPUB format exists', async () => {
    query.mockImplementation((sql: string) =>
      Promise.resolve(sql.includes('book_format_entity') ? [] : [{ revision: '1' }]),
    );
    repository.findOne.mockResolvedValueOnce(mockSavedPosition);
    await service.save({
      bookId: mockSavedPosition.bookId,
      userId: mockSavedPosition.userId,
      position: 'audio:120.5',
      deviceName: 'Web',
      percentage: 0.2,
    });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ position: 'audio:120.5', location: null, revision: null }),
    );
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO koreader_book_progress'))).toBe(false);
  });

  function formatQueries(
    audioChapters = [
      { title: 'Opening', startTime: 0 },
      { title: 'Chapter II: The Door', startTime: 80 },
    ],
  ) {
    query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('SELECT f.id,f.format')
          ? [
              { id: 'epub-format', format: BookFormatType.EPUB, audio_chapters: null },
              { id: 'audio-format', format: BookFormatType.M4B, audio_chapters: audioChapters },
            ]
          : sql.includes('SET revision=revision+1')
            ? [[{ revision: '2' }], 1]
            : [{ id: 'epub-format', revision: '2' }],
      ),
    );
  }

  test('retains the EPUB position and computes M4B progress through the last embedded chapter', async () => {
    formatQueries();
    repository.findOne.mockResolvedValueOnce(mockSavedPosition).mockResolvedValueOnce(mockSavedPosition);
    await service.save({
      ...saveRequest,
      position: '{"type":"audio","time":140}',
      format: BookFormatType.M4B,
      audioDuration: 200,
    });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        format: BookFormatType.M4B,
        formatPositions: expect.objectContaining({
          M4B: expect.objectContaining({ chapter: { title: 'Chapter II: The Door', progression: 0.5 } }),
          EPUB: expect.objectContaining({ position: mockSavedPosition.position }),
        }),
      }),
    );
  });

  test('preserves an existing M4B snapshot while saving verified EPUB chapter coordinates', async () => {
    formatQueries();
    const audio: FormatPosition = {
      position: '{"type":"audio","time":140}',
      percentage: 0.7,
      deviceName: 'Browser',
      location: null,
      revision: '1',
      updatedAt: '2026-12-04T10:00:00Z',
      formatId: 'audio-format',
      chapter: { title: 'The Door', progression: 0.5 },
    };
    const previous = {
      ...mockSavedPosition,
      format: BookFormatType.M4B,
      position: audio.position,
      revision: audio.revision,
      updatedAt: new Date(audio.updatedAt),
      formatPositions: { M4B: audio },
    };
    repository.findOne.mockResolvedValueOnce(previous).mockResolvedValueOnce(previous);
    const location: PortableLocation = {
      version: 1,
      formatId: 'epub-format',
      contentHash: 'hash',
      mapFingerprint: 'map',
      href: 'one.xhtml',
      resourceProgression: 0.5,
      chapterId: 'door',
      chapterProgression: 0.5,
      basis: 'text',
    };
    locations.validate.mockResolvedValue(location);
    locations.map.mockResolvedValue({
      chapters: [{ id: 'door', title: 'The Door', kind: 'chapter', start: 0, end: 100 }],
    });
    await service.save({ ...saveRequest, format: BookFormatType.EPUB, location });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        formatPositions: expect.objectContaining({
          M4B: audio,
          EPUB: expect.objectContaining({ chapter: { title: 'The Door', progression: 0.5 } }),
        }),
      }),
    );
  });

  test.each([false, true])(
    'keeps the latest legacy listening position even with an older snapshot: %s',
    async (hasSnapshot) => {
      formatQueries();
      const previous = {
        ...mockSavedPosition,
        position: '{"type":"audio","time":35}',
        formatPositions: hasSnapshot
          ? {
              M4B: {
                position: '{"type":"audio","time":10}',
                percentage: 0.1,
                deviceName: 'Browser',
                location: null,
                revision: '0',
                updatedAt: '2026-12-04T10:00:00Z',
                formatId: 'audio-format',
                chapter: null,
              },
            }
          : null,
      };
      repository.findOne.mockResolvedValueOnce(previous).mockResolvedValueOnce(previous);
      await service.save({ ...saveRequest, format: BookFormatType.EPUB });
      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          formatPositions: expect.objectContaining({
            M4B: expect.objectContaining({ position: previous.position, chapter: null }),
          }),
        }),
      );
    },
  );

  test('does not publish ambiguous audio chapter titles as a usable synchronization coordinate', async () => {
    formatQueries([
      { title: 'The Door', startTime: 0 },
      { title: 'Chapter II: The Door', startTime: 80 },
    ]);
    repository.findOne.mockResolvedValue(mockSavedPosition);
    await service.save({
      ...saveRequest,
      position: '{"type":"audio","time":140}',
      format: BookFormatType.M4B,
      audioDuration: 200,
    });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        formatPositions: expect.objectContaining({ M4B: expect.objectContaining({ chapter: null }) }),
      }),
    );
  });

  test('rejects an unavailable format or an invalid audiobook timestamp without overwriting positions', async () => {
    formatQueries();
    repository.findOne.mockResolvedValue(mockSavedPosition);
    await expect(service.save({ ...saveRequest, format: BookFormatType.MP3 })).rejects.toThrow('not available');
    await expect(
      service.save({
        ...saveRequest,
        format: BookFormatType.M4B,
        position: '{"type":"audio","time":250}',
        audioDuration: 200,
      }),
    ).rejects.toThrow('Invalid audiobook');
    expect(repository.save).not.toHaveBeenCalled();
  });
});
