import { DynamicModule, Module, Type } from '@nestjs/common';
import { MemoryStorageModule } from './memory-storage.module';

export type IDismissibleStorageModuleOptions = {
  storage?: Type<any> | DynamicModule;
};

@Module({
  imports: [MemoryStorageModule.forRoot()],
  exports: [MemoryStorageModule],
})
export class StorageModule {}
