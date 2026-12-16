// Vite bundles imported stylesheets; tsc only needs to know the import is fine.
declare module '*.css';
// ?inline: the stylesheet as a string, which goes where the module using it
// goes (out of the build with a dev-only one).
declare module '*.css?inline' {
  const css: string;
  export default css;
}
