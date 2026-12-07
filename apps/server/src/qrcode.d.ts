declare module "qrcode" {
  const QRCode: {
    toDataURL(text: string, opts?: { margin?: number; width?: number; errorCorrectionLevel?: "L" | "M" | "Q" | "H" }): Promise<string>;
    /** The code's squares: `size` across, `data[y * size + x]` set where a square is dark. */
    create(text: string, opts?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" }): { modules: { size: number; data: Uint8Array } };
  };
  export default QRCode;
}
