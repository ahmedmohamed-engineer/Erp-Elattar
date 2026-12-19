import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_METADATA_KEY = 'atara:idempotent';

export const Idempotent = (): MethodDecorator => SetMetadata(IDEMPOTENT_METADATA_KEY, true);
