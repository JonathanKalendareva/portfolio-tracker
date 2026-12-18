// Colour the page before its first paint, from what this browser used last. Loaded as a plain
// script in the head (the page allows no inline script); app.js then asks the server, whose copy wins.
try {
  const s = JSON.parse(localStorage.getItem('gold-stack.wada') || '{}');
  window.WadaPalettes.apply(s.palette, s.theme, s.gainLoss, s.marks);
} catch {
  window.WadaPalettes?.apply();
}
