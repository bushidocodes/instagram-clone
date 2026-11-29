interface ImportMetaEnv {
  readonly VITE_VAPID_PUBLIC_KEY?: string;
  readonly VITE_API_SERVER?: string;
  readonly [key: string]: string | boolean | undefined;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.js?raw" {
  const source: string;
  export default source;
}

declare module "*.ts?raw" {
  const source: string;
  export default source;
}
