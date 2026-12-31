'use client';

import { useEffect } from 'react';

/**
 * Tracks mobile virtual keyboard height via visualViewport and ensures the active
 * input and its primary submit CTA remain scrolled into view.
 */
export function MobileViewportSync() {
  useEffect(() => {
    function syncViewport() {
      const vv = window.visualViewport;
      const top = vv?.offsetTop ?? 0;
      const height = vv?.height ?? window.innerHeight;
      const kb = Math.max(0, Math.round(window.innerHeight - height - top));
      document.documentElement.style.setProperty('--keyboard', `${kb}px`);
      document.documentElement.classList.toggle('kb-open', kb > 80);

      const el = document.activeElement as HTMLElement | null;
      if (
        !el ||
        !['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ||
        (el as HTMLInputElement).type === 'checkbox'
      ) {
        return;
      }

      const rect = el.getBoundingClientRect();
      const bottom = top + height - 14;
      let end = rect.bottom;
      const block = el.closest(
        '.dr, .pa-drawer, .pa-sheet, .soft, .swg-root, .assign-action-col, .assign-work-grid, .modal, form'
      );
      const mainBtn = block?.querySelector(
        'button.btn.dark, button.solid, button.swg-btn-primary, button.pa-btn-solid, button.pc-btn-primary, button[type="submit"]'
      ) as HTMLElement | null;

      if (mainBtn) {
        const target = mainBtn.getBoundingClientRect();
        if (target.top >= rect.bottom && target.bottom - rect.top < height - 36) {
          end = target.bottom;
        }
      }

      if (rect.top < top + 12 || end > bottom) {
        const delta =
          rect.top < top + 12 || rect.height > height - 45
            ? rect.top - top - 18
            : end - bottom + 10;
        if (block instanceof HTMLElement && block.scrollHeight > block.clientHeight + 4) {
          block.scrollBy({ top: delta, behavior: 'auto' });
        } else {
          window.scrollBy({ top: delta, behavior: 'auto' });
        }
      }
    }

    const onFocusIn = () => {
      window.requestAnimationFrame(syncViewport);
      window.setTimeout(syncViewport, 220);
    };

    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);
    syncViewport();

    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
    };
  }, []);

  return null;
}
