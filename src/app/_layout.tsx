import { DarkTheme, DefaultTheme, ThemeProvider, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as WebBrowser from 'expo-web-browser';
import { lazy, Suspense, useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AuthGate } from '@/components/auth-gate';
import { SecurityLockdownGate } from '@/components/security-lockdown-overlay';
import { AppErrorFallback } from '@/components/ui/section-error-boundary';
import { ToastProvider } from '@/components/ui/toast';
import { WorkspaceLoading } from '@/components/ui/workspace-loading';
import { AuthProvider, useAuth } from '@/store/auth-store';
import { ThemePreferenceProvider, useThemePreference } from '@/store/theme-store';

const LazyAuthenticatedWorkspace = lazy(() => import('@/components/authenticated-workspace'));

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return <AppErrorFallback error={error} retry={retry} />;
}

try {
  WebBrowser.maybeCompleteAuthSession();
} catch {
  // Safe no-op during static rendering.
}

SplashScreen.preventAutoHideAsync();

function SplashWatcher() {
  const { loading, canEnterApp } = useAuth();

  useEffect(() => {
    if (!loading && !canEnterApp) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [loading, canEnterApp]);

  return null;
}

function AppShell() {
  const { isDark } = useThemePreference();

  return (
    <ThemeProvider value={isDark ? DarkTheme : DefaultTheme}>
      <AuthProvider>
        <ToastProvider>
          <StatusBar style={isDark ? 'light' : 'dark'} />
          <SplashWatcher />
          <SecurityLockdownGate>
            <AuthGate>
              <Suspense fallback={<WorkspaceLoading label="Đang tải không gian lớp học..." />}>
                <LazyAuthenticatedWorkspace />
              </Suspense>
            </AuthGate>
          </SecurityLockdownGate>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemePreferenceProvider>
        <AppShell />
      </ThemePreferenceProvider>
    </SafeAreaProvider>
  );
}
