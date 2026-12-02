// ES modules keep the extension's optional features out of the first paint.
// Browsers require a classic script when the HTML is opened directly from disk.
{
  const script = document.createElement('script');
  if (location.protocol === 'file:') {
    script.src = 'preview/newtab.js';
  } else {
    script.type = 'module';
    script.src = 'newtab.js';
  }
  document.head.append(script);
}
