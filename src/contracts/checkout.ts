export type Source = {
  root: string;
  relative: string;
  identity: string;
  common: string;
  base: string;
  branch: string;
};
export type Checkout = {
  job: string;
  directory: string;
  owner: string;
  branch: string;
  base: string;
  identity?: string;
  pid?: number;
  birth?: string;
  state:
    | "creating"
    | "ready"
    | "releasing"
    | "released"
    | "retained"
    | "transferred";
  accepted?: string;
  reviewProof?: string;
};
