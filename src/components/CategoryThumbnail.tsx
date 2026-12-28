import {useEffect, useState} from 'react';
import {
  Droplets,
  Flame,
  Layers,
  Package,
  ShoppingBag,
  Snowflake,
  Soup,
  Sparkles,
  Utensils,
  UtensilsCrossed,
} from 'lucide-react';
import type {ItemDisplayMeta} from '../types/cimol';

interface CategoryThumbnailProps {
  category: ItemDisplayMeta;
  size?: 'xs' | 'sm' | 'md';
  rounded?: 'full' | 'lg' | 'xl';
}

function getFallbackIconAndTheme(key: ItemDisplayMeta['key']) {
  switch (key) {
    case 'paperBag':
      return {
        Icon: ShoppingBag,
        boxClass:
          'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70',
      };
    case 'paperBowl':
      return {
        Icon: Soup,
        boxClass:
          'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70',
      };
    case 'bumbuKaldu':
      return {
        Icon: Sparkles,
        boxClass:
          'bg-yellow-50 text-yellow-700 border border-yellow-200 dark:bg-yellow-950/50 dark:text-yellow-300 dark:border-yellow-800/70',
      };
    case 'bumbuKejuPedas':
      return {
        Icon: Package,
        boxClass:
          'bg-orange-50 text-orange-700 border border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800/70',
      };
    case 'chiliOil':
      return {
        Icon: Flame,
        boxClass:
          'bg-red-50 text-red-600 border border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800/70',
      };
    case 'pilusCikur':
      return {
        Icon: Layers,
        boxClass:
          'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70',
      };
    case 'sendok':
      return {
        Icon: UtensilsCrossed,
        boxClass:
          'bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
    case 'kuah':
      return {
        Icon: Soup,
        boxClass:
          'bg-red-50 text-red-600 border border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800/70',
      };
    case 'frozen':
      return {
        Icon: Snowflake,
        boxClass:
          'bg-sky-50 text-sky-600 border border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800/70',
      };
    case 'airMineral':
      return {
        Icon: Droplets,
        boxClass:
          'bg-cyan-50 text-cyan-600 border border-cyan-200 dark:bg-cyan-950/50 dark:text-cyan-300 dark:border-cyan-800/70',
      };
    case 'mix':
      return {
        Icon: Layers,
        boxClass:
          'bg-rose-50 text-rose-600 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/70',
      };
    default:
      return {
        Icon: Utensils,
        boxClass:
          'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
  }
}

export function CategoryThumbnail({
  category,
  size = 'md',
  rounded = 'xl',
}: CategoryThumbnailProps) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [category.imagePath]);

  const sizeClass =
    size === 'xs'
      ? 'w-9 h-9'
      : size === 'sm'
        ? 'w-10 h-10'
        : 'w-12 h-12 sm:w-14 sm:h-14';
  const radiusClass =
    rounded === 'full' ? 'rounded-full' : rounded === 'lg' ? 'rounded-lg' : 'rounded-xl';

  if (!category.imagePath || hasError) {
    const {Icon, boxClass} = getFallbackIconAndTheme(category.key);
    return (
      <div
        className={`${sizeClass} ${radiusClass} ${boxClass} shrink-0 flex items-center justify-center`}
        aria-label={category.name}
      >
        <Icon className="w-4 h-4" />
      </div>
    );
  }

  return (
    <img
      src={category.imagePath}
      alt={category.name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setHasError(true)}
      className={`${sizeClass} ${radiusClass} shrink-0 object-cover bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/70`}
    />
  );
}
