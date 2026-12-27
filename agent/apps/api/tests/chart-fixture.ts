import { readFileSync } from 'node:fs';
export const chart = (name: string) => readFileSync(new URL(`fixtures/${name}.jpg`, import.meta.url));
