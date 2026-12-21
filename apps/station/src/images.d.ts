/** Metro turns an imported image into an asset number for `<Image source>`. */
declare module '*.png' {
  const asset: number;
  export default asset;
}
