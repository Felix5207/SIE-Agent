export const getDesktop=()=>typeof window==='undefined'?null:window.sieDesktop||null;
export const isDesktopApp=()=>!!getDesktop()?.isDesktop;
