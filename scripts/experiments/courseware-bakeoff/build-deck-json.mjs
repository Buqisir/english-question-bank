import { deck } from './deck-data.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync('out', { recursive: true });
writeFileSync('out/deck.json', JSON.stringify(deck, null, 1));
