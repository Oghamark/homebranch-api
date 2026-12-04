import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { OpdsBasicAuthGuard } from 'src/common/guards/opds-basic-auth.guard';
import { BookService } from 'src/modules/book/catalog/book.service';
import { BookShelfService } from 'src/modules/book-shelf/book-shelf.service';
import { OpdsV1Builder } from 'src/modules/opds/opds-v1.builder';
import { OpdsV1Controller } from 'src/modules/opds/opds-v1.controller';
import { OpdsV2Builder } from 'src/modules/opds/opds-v2.builder';
import { OpdsV2Controller } from 'src/modules/opds/opds-v2.controller';
import { STORAGE_SERVICE_TOKEN } from 'src/modules/storage/storage.interface';
import { Readable } from 'node:stream';

describe('OPDS controllers (e2e)', () => {
  let app: INestApplication<App>;

  const mockBookService = {
    getBooks: jest.fn(),
    getNewArrivals: jest.fn(),
    getDownload: jest.fn(),
  };

  const mockBookShelfService = {
    getBookShelves: jest.fn(),
    getBookShelfById: jest.fn(),
    getBookShelfBooks: jest.fn(),
  };

  const mockStorage = {
    getFileStream: jest.fn(),
  };

  const mockOpdsV1Builder = {
    buildCatalogFeed: jest.fn().mockReturnValue('<feed />'),
    buildAllBooksFeed: jest.fn().mockReturnValue('<books />'),
    buildNewArrivalsFeed: jest.fn().mockReturnValue('<new />'),
    buildBookShelvesFeed: jest.fn().mockReturnValue('<shelves />'),
    buildBookShelfFeed: jest.fn().mockReturnValue('<shelf />'),
    buildSearchFeed: jest.fn().mockReturnValue('<search />'),
    buildOpenSearchDescription: jest.fn().mockReturnValue('<open-search />'),
  };

  const mockOpdsV2Builder = {
    buildCatalogFeed: jest.fn().mockReturnValue('{}'),
    buildAllBooksFeed: jest.fn().mockReturnValue('{"all":true}'),
    buildNewArrivalsFeed: jest.fn().mockReturnValue('{"new":true}'),
    buildBookShelvesFeed: jest.fn().mockReturnValue('{"shelves":true}'),
    buildBookShelfFeed: jest.fn().mockReturnValue('{"shelf":true}'),
    buildSearchFeed: jest.fn().mockReturnValue('{"search":true}'),
  };

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [OpdsV1Controller, OpdsV2Controller],
      providers: [
        { provide: BookService, useValue: mockBookService },
        { provide: BookShelfService, useValue: mockBookShelfService },
        { provide: OpdsV1Builder, useValue: mockOpdsV1Builder },
        { provide: OpdsV2Builder, useValue: mockOpdsV2Builder },
        { provide: STORAGE_SERVICE_TOKEN, useValue: mockStorage },
      ],
    })
      .overrideGuard(OpdsBasicAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    jest.clearAllMocks();
    await app.close();
  });

  test('serves v1 books feed from BookService', async () => {
    mockBookService.getBooks.mockResolvedValueOnce({ data: [], total: 0, limit: 20, offset: 0, nextCursor: null });

    const response = await request(app.getHttpServer()).get('/opds/v1/books').expect(200);

    expect(response.text).toBe('<books />');
    expect(mockBookService.getBooks).toHaveBeenCalledWith({ limit: 20, offset: 0 });
    expect(mockOpdsV1Builder.buildAllBooksFeed).toHaveBeenCalled();
  });

  test('streams v1 downloads with their original headers and contents', async () => {
    mockBookService.getDownload.mockResolvedValueOnce({
      book: { title: 'Download Book' },
      format: 'EPUB',
      fileName: 'download.epub',
    });
    mockStorage.getFileStream.mockResolvedValueOnce({
      stream: Readable.from(Buffer.from('book contents')),
      mimeType: 'application/epub+zip',
      size: 13,
    });

    const response = await request(app.getHttpServer()).get('/opds/v1/download/book-1').expect(200);

    expect(response.headers['content-type']).toBe('application/epub+zip');
    expect(response.headers['content-disposition']).toBe('attachment; filename="Download Book.epub"');
    expect(response.text).toBe('book contents');
  });

  test('serves v1 new arrivals feed from BookService', async () => {
    mockBookService.getNewArrivals.mockResolvedValueOnce({
      data: [],
      total: 0,
      limit: 20,
      offset: 0,
      nextCursor: null,
    });

    const response = await request(app.getHttpServer()).get('/opds/v1/books/new').expect(200);

    expect(response.text).toBe('<new />');
    expect(mockBookService.getNewArrivals).toHaveBeenCalledWith(20, 0, undefined);
  });

  test('includes the forwarded prefix in the v1 auth document ID', async () => {
    const response = await request(app.getHttpServer())
      .get('/opds/v1/auth')
      .set('x-forwarded-prefix', '/api')
      .expect(200);

    expect((JSON.parse(response.text) as { id: string }).id).toContain('/api/opds/v1/auth');
  });

  test('passes the forwarded prefix to the v1 catalog builder', async () => {
    await request(app.getHttpServer())
      .get('/opds/v1/catalog')
      .set('x-forwarded-proto', 'https')
      .set('x-forwarded-host', 'catalog.example')
      .set('x-forwarded-prefix', '/api')
      .expect(200);

    expect(mockOpdsV1Builder.buildCatalogFeed).toHaveBeenCalledWith('https://catalog.example/api');
  });

  test('serves v2 search feed from BookService', async () => {
    mockBookService.getBooks.mockResolvedValueOnce({ data: [], total: 0, limit: 20, offset: 0, nextCursor: null });

    const response = await request(app.getHttpServer()).get('/opds/v2/search?q=test').expect(200);

    expect(response.text).toBe('{"search":true}');
    expect(mockBookService.getBooks).toHaveBeenCalledWith({ query: 'test', limit: 20, offset: 0 });
    expect(mockOpdsV2Builder.buildSearchFeed).toHaveBeenCalled();
  });

  test('passes the forwarded prefix to the v2 catalog builder', async () => {
    await request(app.getHttpServer())
      .get('/opds/v2/catalog')
      .set('x-forwarded-proto', 'https')
      .set('x-forwarded-host', 'catalog.example')
      .set('x-forwarded-prefix', '/api')
      .expect(200);

    expect(mockOpdsV2Builder.buildCatalogFeed).toHaveBeenCalledWith('https://catalog.example/api');
  });
});
