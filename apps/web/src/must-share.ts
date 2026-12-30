/** An iPhone downloads nothing for an app on its home screen: https://bugs.webkit.org/show_bug.cgi?id=275288 */
export const mustShare = (file: File): boolean =>
  Reflect.get(navigator, 'standalone') === true && navigator.canShare?.({ files: [file] });
