import React from 'react';
import { ChevronLeft, Lock } from 'lucide-react';
import './ServiceCardsGrid.css';

/** One home-page service tile, already resolved (sorted, enabled/disabled, icon chosen). */
export interface ServiceCardItem {
  id: string;
  nameAr: string;
  descriptionAr: string;
  color: string;
  icon: React.ReactNode;
  isClickable: boolean;
  isActive: boolean;
  lockedLabel: string;
  onClick: () => void;
}

/**
 * The 2026 home page identity: a left-to-right (RTL) feature-row card instead of the old
 * icon-above-title tile. Kept in its own file and its own class names (svcg2-*) on purpose,
 * so it can never collide with another page's CSS the way `.card-title` once did — see
 * src/styles/dashboardCardStyles.test.ts.
 */
const ServiceCardsGrid: React.FC<{ items: ServiceCardItem[] }> = ({ items }) => (
  <div className="svcg2-grid">
    {items.map((item) => (
      <button
        key={item.id}
        type="button"
        className={`svcg2-card${item.isClickable ? '' : ' svcg2-card-locked'}`}
        style={{ '--svcg2-color': item.color } as React.CSSProperties}
        onClick={item.onClick}
        disabled={!item.isActive}
      >
        <span className="svcg2-icon">{item.icon}</span>
        <span className="svcg2-body">
          <span className="svcg2-title">{item.nameAr}</span>
          <span className="svcg2-desc">{item.descriptionAr}</span>
          {!item.isClickable && (
            <span className="svcg2-locked-label">
              <Lock size={12} aria-hidden="true" /> {item.lockedLabel}
            </span>
          )}
        </span>
        <span className="svcg2-chevron" aria-hidden="true">
          <ChevronLeft size={18} />
        </span>
      </button>
    ))}
  </div>
);

export default ServiceCardsGrid;
