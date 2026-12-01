import { useEffect, useState } from 'react';
import type { FinalReviewVideoCard } from '../domain/types.ts';
import { subscribeFinalReviewVideos } from '../infrastructure/videoRepository.ts';

export function useFinalReviewVideoCatalog() {
  const [videos, setVideos] = useState<FinalReviewVideoCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = subscribeFinalReviewVideos(
      (next) => {
        setVideos(next);
        setLoading(false);
        setError(null);
      },
      (failure) => {
        setLoading(false);
        setError(failure.message);
      }
    );
    return unsubscribe;
  }, []);

  return { videos, error, loading };
}
