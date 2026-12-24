// @policy-table
export type LayoutProfile = 'phone-single' | 'wide-2col' | 'wide-3col';

export interface LayoutProfileInput {
  width: number;
  height?: number;
}

export interface LayoutResolution {
  profile: LayoutProfile;
  columns: number;
}

export function resolveLayoutProfile({ width }: LayoutProfileInput): LayoutResolution {
return (width >= 1680) ? (() => {
    return { profile: 'wide-3col', columns: 3 };
  })() : (width >= 1040) ? (() => {
    return { profile: 'wide-2col', columns: 2 };
  })() : (() => {
return { profile: 'phone-single', columns: 1 };
})();
}
