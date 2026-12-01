import React from 'react';
import { Flame, Gem, Shield, X } from 'lucide-react';

interface HowToPlayModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Beginner-friendly visual tutorial modal using inline SVG ray diagrams
 * so players grasp mirrors, splitters, goals, and traps in seconds.
 */
export const HowToPlayModal: React.FC<HowToPlayModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>How to Play</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <p className="modal-lead">
          Guide the blue laser to light up <strong>every green goal</strong>. Avoid{' '}
          <strong>red traps</strong>!
        </p>

        {/* Visual 3-card beam diagram showing how pieces redirect lasers */}
        <div className="tutorial-diagrams">
          <div className="diagram-card">
            <svg viewBox="0 0 90 90" className="diagram-svg" aria-hidden="true">
              <rect x="4" y="4" width="82" height="82" rx="10" className="diag-box" />
              <line x1="10" y1="45" x2="45" y2="45" className="diag-beam" />
              <line x1="45" y1="45" x2="45" y2="12" className="diag-beam" />
              <polygon points="45,8 40,17 50,17" className="diag-arrow" />
              <line x1="33" y1="57" x2="57" y2="33" className="diag-mirror" />
            </svg>
            <strong>/ Mirror</strong>
            <span>Bounces 90°</span>
          </div>

          <div className="diagram-card">
            <svg viewBox="0 0 90 90" className="diagram-svg" aria-hidden="true">
              <rect x="4" y="4" width="82" height="82" rx="10" className="diag-box" />
              <line x1="10" y1="45" x2="45" y2="45" className="diag-beam" />
              <line x1="45" y1="45" x2="45" y2="78" className="diag-beam" />
              <polygon points="45,82 40,73 50,73" className="diag-arrow" />
              <line x1="33" y1="33" x2="57" y2="57" className="diag-mirror" />
            </svg>
            <strong>\ Mirror</strong>
            <span>Bounces 90°</span>
          </div>

          <div className="diagram-card">
            <svg viewBox="0 0 90 90" className="diagram-svg" aria-hidden="true">
              <rect x="4" y="4" width="82" height="82" rx="10" className="diag-box" />
              <line x1="10" y1="45" x2="45" y2="45" className="diag-beam" />
              <line x1="45" y1="45" x2="45" y2="12" className="diag-beam" />
              <line x1="45" y1="45" x2="45" y2="78" className="diag-beam" />
              <polygon points="45,8 40,17 50,17" className="diag-arrow" />
              <polygon points="45,82 40,73 50,73" className="diag-arrow" />
              <polygon points="45,30 60,45 45,60 30,45" className="diag-splitter" />
            </svg>
            <strong>❖ Splitter</strong>
            <span>Splits 1 into 2</span>
          </div>
        </div>

        {/* Simple 2x2 tile guide */}
        <div className="tile-guide-grid">
          <div className="tile-guide-item">
            <span className="legend-badge badge-green">
              <span className="mini-goal-swatch" />
            </span>
            <div>
              <strong>Green Goal</strong>
              <p>Light up all goals to win.</p>
            </div>
          </div>

          <div className="tile-guide-item">
            <span className="legend-badge badge-red">
              <Flame size={15} />
            </span>
            <div>
              <strong>Red Trap</strong>
              <p>Don&apos;t hit! Shorts the circuit.</p>
            </div>
          </div>

          <div className="tile-guide-item">
            <span className="legend-badge badge-wall">
              <Shield size={14} />
            </span>
            <div>
              <strong>Wall</strong>
              <p>Stops any laser beam.</p>
            </div>
          </div>

          <div className="tile-guide-item">
            <span className="legend-badge badge-amber">
              <Gem size={15} />
            </span>
            <div>
              <strong>Bonus Star</strong>
              <p>Optional pass-through bonus.</p>
            </div>
          </div>
        </div>

        <div className="controls-tip">
          <strong>Easy Controls:</strong> Click any empty square to place your chosen piece. Click
          it again to switch pieces, or right-click to clear.
        </div>

        <button type="button" className="primary-btn full-width" onClick={onClose}>
          Got It — Let&apos;s Play
        </button>
      </div>
    </div>
  );
};
