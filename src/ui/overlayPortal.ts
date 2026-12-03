import { createContext, type RefObject } from 'react';

// Floating controls stay in their owning sheet, outside its scrolling form.
export const OverlayPortalContext = createContext<RefObject<HTMLElement | null> | null>(null);
