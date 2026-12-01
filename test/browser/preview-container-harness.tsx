import React from 'react';
import { createRoot } from 'react-dom/client';
import RefreshingIcon from '../../src/webview/components/RefreshingIcon';
import SidebarToc from '../../src/webview/components/SidebarToc';
import PreviewContainer from '../../src/webview/containers/preview';

/**
 * Minimal mount of the real preview container so browser tests can drive
 * `updateHtml` / `initEvents` / `renderMathJax` / `initPresentationEvent`
 * without the full preview UI
 * (monaco, context menu, …).
 */
function Harness() {
  const {
    clickSidebarTocButton,
    hiddenPreviewElement,
    isRefreshingPreview,
    previewElement,
  } = PreviewContainer.useContainer();
  return (
    <>
      <div
        className="crossnote markdown-preview hidden-preview"
        data-fore="preview"
        ref={hiddenPreviewElement}
      />
      <div
        className="crossnote markdown-preview"
        data-for="preview"
        ref={previewElement}
      />
      {window.location.pathname === '/sidebar-position.html' && (
        <>
          <button
            onClick={clickSidebarTocButton}
            style={{ position: 'fixed', zIndex: 50, top: 0, right: 0 }}
          >
            Toggle sidebar TOC
          </button>
          <SidebarToc />
        </>
      )}
      {isRefreshingPreview && (
        <div data-testid="refreshing-icon">
          <RefreshingIcon />
        </div>
      )}
    </>
  );
}

const mount = document.createElement('div');
document.body.appendChild(mount);
createRoot(mount).render(
  <PreviewContainer.Provider>
    <Harness />
  </PreviewContainer.Provider>,
);
