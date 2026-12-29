'use client';
import { AddCard } from './type-in.tsx';

/** Any card, graded or not: first its picture, and then what it is. */
export default function TakePicture() {
  return <AddCard hasPhotoFirst />;
}
