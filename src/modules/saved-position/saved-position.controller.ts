import { Body, Controller, Delete, Get, HttpCode, Param, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/common/guards/jwt-auth.guard';
import { SavePositionDto } from 'src/modules/saved-position/dto/save-position.dto';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { SavedPositionService } from 'src/modules/saved-position/saved-position.service';
import { tenantScope } from 'src/common/utils/cloud';

@Controller('users/:userId/saved-positions')
@UseGuards(JwtAuthGuard)
export class SavedPositionController {
  constructor(private readonly savedPositionService: SavedPositionService) {}

  @Get()
  getSavedPositions(@CurrentUser() currentUser: Express.User) {
    return this.savedPositionService.findAllByUser(currentUser.id);
  }

  @Get('book-ids')
  getReadingBookIds(@CurrentUser() currentUser: Express.User) {
    return this.savedPositionService.findReadingBookIds(currentUser.id, tenantScope(currentUser));
  }

  @Get(':bookId')
  getSavedPosition(@CurrentUser() currentUser: Express.User, @Param('bookId') bookId: string) {
    return this.savedPositionService.findByBookAndUser(bookId, currentUser.id);
  }

  @Put(':bookId')
  savePosition(
    @CurrentUser() currentUser: Express.User,
    @Param('bookId') bookId: string,
    @Body() dto: SavePositionDto,
  ) {
    return this.savedPositionService.save({
      bookId,
      userId: currentUser.id,
      position: dto.position,
      deviceName: dto.deviceName,
      percentage: dto.percentage,
      ...(dto.format === undefined ? {} : { format: dto.format }),
      ...(dto.audioDuration === undefined ? {} : { audioDuration: dto.audioDuration }),
      ...(dto.location === undefined ? {} : { location: dto.location }),
    });
  }

  @Delete(':bookId')
  @HttpCode(204)
  deleteSavedPosition(@CurrentUser() currentUser: Express.User, @Param('bookId') bookId: string) {
    return this.savedPositionService.delete(bookId, currentUser.id);
  }
}
