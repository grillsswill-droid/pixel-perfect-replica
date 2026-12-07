import { createServerFn } from '@tanstack/react-start';
import { cravingSchema } from './cravings';
export const recommendCravings = createServerFn({ method: 'POST' })
  .inputValidator(input => cravingSchema.parse(input))
  .handler(async ({ data }) => {
    const { findCravingMatches } = await import('./cravings.server');
    return findCravingMatches(data);
  });
