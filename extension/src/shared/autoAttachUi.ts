/**
 * Shared DOM binder for the "Auto-attach image" optional permissions section
 * rendered on both options.html and onboarding.html.
 */

import { ATTACH_TARGETS, ORDERED_ATTACH_SITE_IDS } from './attachTargets';
import type { ActionDestinationId } from './destinations';

export interface SitePermissionRowElements {
  siteId: ActionDestinationId;
  statusEl: HTMLElement | null;
  enableBtn: HTMLButtonElement | null;
  disableBtn: HTMLButtonElement | null;
}

async function refreshSiteRow(row: SitePermissionRowElements): Promise<void> {
  const origin = ATTACH_TARGETS[row.siteId].originPattern;

  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) {
    if (row.statusEl) {
      row.statusEl.textContent = 'Unavailable in this context';
    }
    return;
  }

  try {
    const granted = await chrome.permissions.contains({ origins: [origin] });
    if (row.statusEl) {
      row.statusEl.textContent = granted
        ? 'Enabled'
        : 'Not enabled (clipboard fallback)';
      row.statusEl.dataset.granted = granted ? 'true' : 'false';
    }
    if (row.enableBtn) {
      row.enableBtn.hidden = granted;
    }
    if (row.disableBtn) {
      row.disableBtn.hidden = !granted;
    }
  } catch (err) {
    console.warn('[DrawSearch] Failed to query optional permission:', origin, err);
  }
}

export function initAutoAttachPermissionsUi(doc: Document = document): void {
  const rows: SitePermissionRowElements[] = ORDERED_ATTACH_SITE_IDS.map(
    (siteId) => ({
      siteId,
      statusEl: doc.getElementById(`attach-status-${siteId}`),
      enableBtn: doc.getElementById(
        `attach-enable-${siteId}`,
      ) as HTMLButtonElement | null,
      disableBtn: doc.getElementById(
        `attach-disable-${siteId}`,
      ) as HTMLButtonElement | null,
    }),
  );

  for (const row of rows) {
    const origin = ATTACH_TARGETS[row.siteId].originPattern;

    row.enableBtn?.addEventListener('click', () => {
      if (!chrome?.permissions?.request) {
        return;
      }
      // Call chrome.permissions.request directly from the click handler
      chrome.permissions.request({ origins: [origin] }, () => {
        void refreshSiteRow(row);
      });
    });

    row.disableBtn?.addEventListener('click', () => {
      if (!chrome?.permissions?.remove) {
        return;
      }
      void chrome.permissions
        .remove({ origins: [origin] })
        .catch((err) => {
          console.warn('[DrawSearch] Failed to remove permission:', origin, err);
        })
        .finally(() => {
          void refreshSiteRow(row);
        });
    });

    void refreshSiteRow(row);
  }

  const refreshAll = () => {
    for (const row of rows) {
      void refreshSiteRow(row);
    }
  };

  chrome?.permissions?.onAdded?.addListener(refreshAll);
  chrome?.permissions?.onRemoved?.addListener(refreshAll);
}
