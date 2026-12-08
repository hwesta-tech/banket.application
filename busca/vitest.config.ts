import { getViteConfig } from 'astro/config';

// Os testes usam os mesmos aliases do app (@ e @app, do tsconfig.json)
export default getViteConfig({ test: { include: ['src/**/*.test.ts'] } } as never);
