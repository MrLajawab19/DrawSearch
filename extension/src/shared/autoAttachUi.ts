/**
 * Shared DOM binder for the "Auto-attach image" optional permissions section
 * rendered on both options.html and onboarding.html.
 */

import {
  ATTACH_TARGETS,
  CHATGPT_AUTO_ATTACH_VISIBLE,
  getPermissionsToRemoveOnDisable,
  getRequestPermissionsPayload,
  getVisibleAutoAttachSiteIds,
  OPTIONAL_CLIPBOARD_READ_PERMISSION,
  type AutoAttachSiteId,
} from './attachTargets';

export interface SitePermissionRowElements {
  siteId: AutoAttachSiteId;
  statusEl: HTMLElement | null;
  enableBtn: HTMLButtonElement | null;
  disableBtn: HTMLButtonElement | null;
}

async function isSiteFullyGranted(siteId: AutoAttachSiteId): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) {
    return false;
  }
  const origin = ATTACH_TARGETS[siteId].originPattern;
  return chrome.permissions.contains({
    permissions: [OPTIONAL_CLIPBOARD_READ_PERMISSION],
    origins: [origin],
  });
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
    const [hasOrigin, hasClipboardRead] = await Promise.all([
      chrome.permissions.contains({ origins: [origin] }),
      chrome.permissions.contains({
        permissions: [OPTIONAL_CLIPBOARD_READ_PERMISSION],
      }),
    ]);
    const granted = hasOrigin && hasClipboardRead;
    if (row.statusEl) {
      if (granted) {
        row.statusEl.textContent = 'Enabled (site access + trusted paste)';
      } else if (hasOrigin && !hasClipboardRead) {
        row.statusEl.textContent =
          'Needs re-enable (missing trusted paste permission)';
      } else {
        row.statusEl.textContent = 'Not enabled (clipboard fallback)';
      }
      row.statusEl.dataset.granted = granted ? 'true' : 'false';
    }
    if (row.enableBtn) {
      row.enableBtn.hidden = granted;
    }
    if (row.disableBtn) {
      row.disableBtn.hidden = !hasOrigin;
    }
  } catch (err) {
    console.warn('[DrawSearch] Failed to query optional permission:', origin, err);
  }
}

export function initAutoAttachPermissionsUi(doc: Document = document): void {
  const visibleSiteIds = getVisibleAutoAttachSiteIds(
    CHATGPT_AUTO_ATTACH_VISIBLE,
  );
  if (!CHATGPT_AUTO_ATTACH_VISIBLE) {
    const chatgptRow = doc.getElementById('attach-row-chatgpt');
    if (chatgptRow) {
      chatgptRow.hidden = true;
    }
  }

  const rows: SitePermissionRowElements[] = visibleSiteIds.map(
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

  const refreshAll = () => {
    for (const r of rows) {
      void refreshSiteRow(r);
    }
  };

  for (const row of rows) {
    const payload = getRequestPermissionsPayload(row.siteId);

    row.enableBtn?.addEventListener('click', () => {
      if (!chrome?.permissions?.request) {
        return;
      }
      // Request site origin and clipboardRead together directly inside the click handler
      chrome.permissions.request(payload, () => {
        refreshAll();
      });
    });

    row.disableBtn?.addEventListener('click', () => {
      if (!chrome?.permissions?.remove) {
        return;
      }
      void (async () => {
        try {
          const grantedChecks = await Promise.all(
            visibleSiteIds.map(async (id) => ({
              id,
              granted: await isSiteFullyGranted(id),
            })),
          );
          const otherGrantedSites = grantedChecks
            .filter((item) => item.granted)
            .map((item) => item.id);
          const removePayload = getPermissionsToRemoveOnDisable(
            row.siteId,
            otherGrantedSites,
          );
          await chrome.permissions.remove(removePayload);
        } catch (err) {
          console.warn(
            '[DrawSearch] Failed to remove permission:',
            row.siteId,
            err,
          );
        } finally {
          refreshAll();
        }
      })();
    });

    void refreshSiteRow(row);
  }

  chrome?.permissions?.onAdded?.addListener(refreshAll);
  chrome?.permissions?.onRemoved?.addListener(refreshAll);
}
