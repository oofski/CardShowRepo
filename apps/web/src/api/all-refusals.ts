import refusals from '../text/refusals.json';
import { addTexts } from './refusal-text.ts';

// The first page does without these. Every screen with a form has them, and whoever is signed in has them at once.
addTexts(refusals.codes);
