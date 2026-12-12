import React, { useState } from 'react';
import { X, Phone, Facebook, Apple, Zap, Sparkles } from 'lucide-react';
import { socialLogin, guestLogin } from '../lib/auth';
import { User as UserType, AdminSettings } from '../types';
import { COUNTRIES } from '../lib/countries';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthSuccess: (user: UserType, isNewUser?: boolean) => void;
  settings?: AdminSettings | null;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  onAuthSuccess,
  settings
}) => {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  
  const [phoneMode, setPhoneMode] = useState<boolean>(false);
  const [phoneNumber, setPhoneNumber] = useState<string>('');
  const [countryCode, setCountryCode] = useState<string>('+212');
  const [countryDropdownOpen, setCountryDropdownOpen] = useState<boolean>(false);
  
  const [step, setStep] = useState<1 | 2>(1);
  const [gender, setGender] = useState<'male' | 'female'>('female');

  const selectedCountry = COUNTRIES.find(c => c.code === countryCode) || COUNTRIES[0];

  React.useEffect(() => {
    if (settings?.firebaseConfig) {
      import('../lib/firebase').then(({ initFirebase }) => {
        initFirebase(settings.firebaseConfig);
      }).catch(() => {});
    }
  }, [settings?.firebaseConfig]);

  if (!isOpen) return null;

  const handleGuestQuickStart = async () => {
    setLoading(true);
    setError(null);
    try {
      let idToken = '';
      if (settings?.firebaseConfig) {
        try {
          const { signInGuest, initFirebase } = await import('../lib/firebase');
          initFirebase(settings.firebaseConfig);
          idToken = await (await signInGuest(settings.firebaseConfig)).getIdToken();
        } catch (fbErr) {
          console.warn('Firebase guest signin fallback to guest session:', fbErr);
        }
      }

      const data = idToken ? await socialLogin(idToken, { gender }) : await guestLogin(gender);

      if (data.user && data.user.role === 'admin') {
        throw new Error('Admin accounts cannot log in to the user frontend.');
      }

      onAuthSuccess(data.user, data.isNewUser);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Guest Auth Failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      {/* Vibrant Backdrop */}
      <div 
        className="absolute inset-0 bg-[#0d0e12]/80 backdrop-blur-md animate-fadeIn"
        onClick={onClose}
      />
      
      <div className="bg-white/10 border border-white/20 backdrop-blur-2xl rounded-[40px] w-full max-w-[420px] shadow-[0_0_100px_rgba(0,230,118,0.15)] relative p-8 md:p-10 flex flex-col items-center animate-slideUp">
        
        {/* Decorative elements */}
        <div className="absolute -top-10 -right-10 w-40 h-40 bg-[#00E676]/30 rounded-full blur-[60px]" />
        <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-blue-500/30 rounded-full blur-[60px]" />

        <button
          onClick={onClose}
          className="absolute top-6 right-6 p-2 bg-black/20 hover:bg-black/40 text-white/70 hover:text-white rounded-full transition-all z-[50]"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Logo Area */}
        <div className="relative z-10 text-center mb-10 w-full flex flex-col items-center">
          <div className={`w-20 h-20 flex items-center justify-center mb-6 ${!settings?.logoUrl ? 'rounded-3xl bg-gradient-to-tr from-[#00E676] to-emerald-400 shadow-lg shadow-[#00E676]/30' : ''}`}>
            {settings?.logoUrl ? (
              <img src={settings.logoUrl} alt="Logo" className="w-full h-full object-contain drop-shadow-md" />
            ) : (
              <Zap className="w-10 h-10 text-black fill-black" />
            )}
          </div>
          
          <h2 className="text-3xl font-black text-white tracking-tight mb-2">
            Join {settings?.siteName || 'SearchInCity'}
          </h2>
        </div>

        {error && (
          <div className="mb-6 w-full p-4 bg-red-500/20 border border-red-500/30 text-red-200 rounded-2xl text-sm font-bold text-center backdrop-blur-md flex items-center justify-center space-x-2">
            <X className="w-4 h-4" />
            <span>{error}</span>
          </div>
        )}
        
        {/* Login Step */}
        <div className="w-full space-y-3.5 relative z-10 animate-fadeIn">
            {!phoneMode ? (
            <>
              {settings?.googleLogin === true && (
                <button
                  disabled={loading}
                  onClick={async () => {
                    try {
                      setLoading(true);
                      setError(null);
                      let cfg = settings?.firebaseConfig;
                      if (!cfg) {
                        try {
                          const { getAdminSettings } = await import('../lib/auth');
                          const fresh = await getAdminSettings();
                          cfg = fresh?.firebaseConfig;
                        } catch (_) {}
                      }
                      const { signInWithGoogle, initFirebase } = await import('../lib/firebase');
                      if (cfg) initFirebase(cfg);
                      const fUser = await signInWithGoogle(cfg);
                      const data = await socialLogin(await fUser.getIdToken(), { gender });
                      onAuthSuccess(data.user);
                      onClose();
                    } catch (e: any) {
                      console.error('Google Auth Failed', e);
                      setError(e.message || 'Google Auth Failed');
                    } finally {
                      setLoading(false);
                    }
                  }}
                  className="group w-full bg-white/95 hover:bg-white text-gray-900 font-extrabold text-sm sm:text-[15px] py-3.5 sm:py-4 px-3 sm:px-5 whitespace-nowrap rounded-2xl transition-all flex items-center justify-center space-x-3 hover:scale-[1.02] active:scale-[0.98] shadow-xl shadow-black/10"
                >
                  <div className="flex-shrink-0 transition-transform group-hover:scale-110">
                    <svg className="w-6 h-6" viewBox="0 0 24 24">
                      <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                    </svg>
                  </div>
                  <span className="truncate">Continue with Google</span>
                </button>
              )}

              {settings?.facebookLogin === true && (
                <button disabled={loading} className="w-full bg-[#1877F2]/90 hover:bg-[#1877F2] text-white font-extrabold text-sm sm:text-[15px] py-3.5 sm:py-4 px-3 sm:px-5 whitespace-nowrap rounded-2xl transition-all flex items-center justify-center space-x-3 hover:scale-[1.02] active:scale-[0.98]">
                  <Facebook className="w-6 h-6 flex-shrink-0" fill="currentColor" stroke="none" />
                  <span className="truncate">Continue with Facebook</span>
                </button>
              )}

              {settings?.appleLogin === true && (
                <button disabled={loading} className="w-full bg-black/80 hover:bg-black text-white border border-white/10 font-extrabold text-sm sm:text-[15px] py-3.5 sm:py-4 px-3 sm:px-5 whitespace-nowrap rounded-2xl transition-all flex items-center justify-center space-x-3 hover:scale-[1.02] active:scale-[0.98]">
                  <Apple className="w-6 h-6 flex-shrink-0" fill="currentColor" stroke="none" />
                  <span className="truncate">Continue with Apple</span>
                </button>
              )}

              {settings?.twitterLogin === true && (
                <button disabled={loading} className="w-full bg-black hover:bg-gray-900 text-white border border-white/20 font-extrabold text-sm sm:text-[15px] py-3.5 sm:py-4 px-3 sm:px-5 whitespace-nowrap rounded-2xl transition-all flex items-center justify-center space-x-3 hover:scale-[1.02] active:scale-[0.98]">
                  <div className="flex-shrink-0">
                    <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current">
                      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
                    </svg>
                  </div>
                  <span className="truncate">Continue with X (Twitter)</span>
                </button>
              )}
              
              {settings?.phoneLogin === true && (
                <button onClick={() => setPhoneMode(true)} disabled={loading} className="w-full bg-white/5 hover:bg-white/10 border border-white/10 text-white font-extrabold text-sm sm:text-[15px] py-3.5 sm:py-4 px-3 sm:px-5 whitespace-nowrap rounded-2xl transition-all flex items-center justify-center space-x-3 hover:scale-[1.02] active:scale-[0.98]">
                  <Phone className="w-5 h-5 flex-shrink-0 text-white/70" />
                  <span className="truncate">Continue with Phone</span>
                </button>
              )}

              {settings?.guestLogin === true && (
                <button
                  onClick={handleGuestQuickStart}
                  disabled={loading}
                  className="group w-full bg-gradient-to-r from-[#00E676]/20 to-emerald-500/20 hover:from-[#00E676]/30 hover:to-emerald-500/30 border border-[#00E676]/30 text-[#00E676] font-extrabold text-sm sm:text-[15px] py-3.5 sm:py-4 px-3 sm:px-5 whitespace-nowrap rounded-2xl transition-all flex items-center justify-center space-x-2 hover:scale-[1.02] active:scale-[0.98] mt-2"
                >
                  <Sparkles className="w-5 h-5 group-hover:animate-pulse" />
                  <span className="truncate">Quick Start as Guest</span>
                </button>
              )}
            </>
          ) : (
            <div className="space-y-4 animate-fadeIn">
              <div className="text-center mb-6">
                <h3 className="text-xl font-bold text-white mb-1">Enter your number</h3>
                <p className="text-xs text-white/60">We'll send a code to verify your phone.</p>
              </div>
              
              <div className="flex bg-black/40 border border-white/20 rounded-2xl p-1 relative">
                {/* Country Code Selector */}
                <div className="relative">
                  <button 
                    onClick={() => setCountryDropdownOpen(!countryDropdownOpen)}
                    className="flex items-center space-x-2 bg-white/10 hover:bg-white/20 px-3 py-3 rounded-xl transition-colors h-full"
                  >
                    <span className="text-xl">{selectedCountry.flag}</span>
                    <span className="text-white font-bold text-sm">{selectedCountry.code}</span>
                  </button>

                  {countryDropdownOpen && (
                    <div className="absolute top-full left-0 mt-2 w-56 bg-[#1a1c23] border border-white/10 rounded-2xl shadow-2xl overflow-hidden z-50 max-h-48 overflow-y-auto">
                      {COUNTRIES.map(c => (
                        <button
                          key={c.code}
                          onClick={() => {
                            setCountryCode(c.code);
                            setCountryDropdownOpen(false);
                          }}
                          className="w-full flex items-center space-x-3 px-4 py-2.5 hover:bg-white/5 text-left transition-colors"
                        >
                          <span className="text-xl">{c.flag}</span>
                          <span className="text-white/90 text-sm font-medium flex-1">{c.name}</span>
                          <span className="text-white/50 text-xs">{c.code}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <input 
                  type="tel" 
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, ''))}
                  placeholder="Phone number"
                  className="flex-1 bg-transparent text-white font-bold text-lg px-4 focus:outline-none placeholder-white/30"
                  autoFocus
                />
              </div>

              <button
                disabled={loading || phoneNumber.length < 6}
                onClick={async () => {
                  setLoading(true);
                  // Mock OTP Send for now or integrate Firebase OTP if needed
                  setTimeout(() => {
                    setLoading(false);
                    setError('SMS OTP is not configured in Demo Mode.');
                  }, 1000);
                }}
                className="w-full bg-[#00E676] hover:bg-[#00C853] text-black font-extrabold text-[15px] py-4 rounded-2xl transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Send Verification Code
              </button>

              <button
                onClick={() => {
                  setPhoneMode(false);
                  setError(null);
                }}
                className="w-full bg-white/5 hover:bg-white/10 text-white font-bold text-sm py-4 rounded-2xl transition-all"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* Policies Text */}
        <p className="text-center text-xs text-white/40 mt-8 leading-relaxed w-full max-w-[280px]">
          By continuing, you agree to our{' '}
          <a href={settings?.termsUrl || '#'} target="_blank" rel="noopener noreferrer" className="font-bold text-white/60 hover:text-white transition-colors">Terms</a>{' '}
          and{' '}
          <a href={settings?.privacyUrl || '#'} target="_blank" rel="noopener noreferrer" className="font-bold text-white/60 hover:text-white transition-colors">Privacy Policy</a>.
        </p>

      </div>
    </div>
  );
};
