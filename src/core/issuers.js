// سجل الجهات الموثوقة (Trust registry)
// نفاذ وشركة المقاول محاكاة: مفاتيحهم الخاصة مضمّنة هنا لأغراض العرض فقط.
// في الإنتاج: المفتاح الخاص عند الجهة نفسها، والتطبيق يحمل المفتاح العام فقط.

export const ISSUERS = {
  'nafath-sim': {
    kind: 'identity',
    jwk: { kty: 'EC', crv: 'P-256', x: '1GQH1j4XbUsRdSpYTf8u9rwHs6YbqC_NqzIiY4YzAW0', y: 'ljv3OeiHKunydwEj-NHdwf7zXseU0414frYP1dOvo6o' }
  },
  'unitedac-sim': {
    kind: 'employer',
    jwk: { kty: 'EC', crv: 'P-256', x: '-RnKdZ8P1L9J7aBM3GD8AOgOS7-YVEbNgmpZnalvoF0', y: 'DajFKnFt2kjamXehkhEUF9HdyfPuPPbMJ5lw3qIgsfM' }
  }
};

export const DEMO_PRIVATE = {
  'nafath-sim': { ...ISSUERS['nafath-sim'].jwk, d: 'Gj4lFjRst2HRMYvz9swnRI7t1yQI3kJ_4kZGQy8AXq0' },
  'unitedac-sim': { ...ISSUERS['unitedac-sim'].jwk, d: 'mVkpYRnEa7jqeJCGfPMd1E2pC-nzb7tJA3kB7DPwa4w' }
};

export const COMPANY_ID = 'rawasi';
export const VCT_ID = 'urn:zp:nafath-identity';
export const VCT_EMP = 'urn:zp:employment';
