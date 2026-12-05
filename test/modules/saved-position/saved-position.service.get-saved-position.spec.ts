import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { mockSavedPosition } from 'test/mocks/savedPositionMocks';
import { SavedPositionService } from 'src/modules/saved-position/saved-position.service';
import { EpubLocationService } from 'src/modules/book/publication/epub-location.service';
import { SavedPositionEntity } from 'src/modules/saved-position/saved-position.entity';
import Mocked = jest.Mocked;
import { BookFormatType } from 'src/modules/book/format/book-format-type.enum';

describe('SavedPositionService.findByBookAndUser', () => {
  let service: SavedPositionService;
  let repository: Mocked<Repository<SavedPositionEntity>>;
  let locations: { compatible: jest.Mock };

  beforeEach(async () => {
    locations = { compatible: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SavedPositionService,
        { provide: EpubLocationService, useValue: locations },
        {
          provide: getRepositoryToken(SavedPositionEntity),
          useValue: {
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

  test('Successfully retrieves a saved position by book and user', async () => {
    repository.findOne.mockResolvedValueOnce(mockSavedPosition);

    const result = await service.findByBookAndUser(mockSavedPosition.bookId, mockSavedPosition.userId);

    expect(repository.findOne).toHaveBeenCalledTimes(1);
    expect(repository.findOne).toHaveBeenCalledWith({
      where: { bookId: mockSavedPosition.bookId, userId: mockSavedPosition.userId },
    });
    expect(result).toEqual(mockSavedPosition);
  });

  test('Throws when saved position not found', async () => {
    repository.findOne.mockResolvedValueOnce(null);

    await expect(service.findByBookAndUser('non-existent-book', 'non-existent-user')).rejects.toThrow(
      'Saved position not found',
    );
  });

  test('invalidates stale EPUB chapter coordinates without losing its saved position', async () => {
    const position: SavedPositionEntity = {
      ...mockSavedPosition,
      format: BookFormatType.M4B,
      location: null,
      formatPositions: {
        EPUB: {
          position: mockSavedPosition.position,
          deviceName: 'Browser',
          percentage: 0.42,
          revision: '1',
          updatedAt: mockSavedPosition.updatedAt.toISOString(),
          formatId: 'epub',
          chapter: { title: 'The Door', progression: 0.5 },
          location: {
            version: 1,
            formatId: 'epub',
            contentHash: 'old-hash',
            mapFingerprint: 'old-map',
            href: 'door.xhtml',
            resourceProgression: 0.5,
            basis: 'text',
          },
        },
      },
    };
    repository.findOne.mockResolvedValueOnce(position);
    locations.compatible.mockResolvedValue(null);
    const result = await service.findByBookAndUser(position.bookId, position.userId);
    expect(result.formatPositions?.EPUB).toMatchObject({
      position: mockSavedPosition.position,
      location: null,
      chapter: null,
    });
    expect(position.formatPositions?.EPUB?.chapter).not.toBeNull();
  });
});
