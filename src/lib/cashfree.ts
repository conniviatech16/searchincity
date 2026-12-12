// Cashfree hosted checkout is opened through their web SDK; there is no plain redirect URL.
// https://www.cashfree.com/docs/payments/online/web/redirect
const SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';

function loadSdk(): Promise<any> {
  const w = window as any;
  if (w.Cashfree) return Promise.resolve(w.Cashfree);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => { script.remove(); reject(new Error('Could not load Cashfree checkout')); };
    script.src = SDK_URL;
    script.onload = () => (w.Cashfree ? resolve(w.Cashfree) : fail());
    script.onerror = fail;
    document.head.appendChild(script);
  });
}

export async function openCashfreeCheckout(paymentSessionId: string, mode: 'sandbox' | 'production') {
  const Cashfree = await loadSdk();
  const result = await Cashfree({ mode }).checkout({ paymentSessionId, redirectTarget: '_self' });
  if (result?.error) throw new Error(result.error.message || 'Cashfree checkout failed');
}
