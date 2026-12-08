/**
 * Authenticated Workspace Tree — lazy-loaded strictly AFTER `AuthGate` verifies
 * a signed-in user so anonymous visitors landing on the login screen never pay
 * for mounting `DecorProvider`, `ClassStoreProvider`, `SavedProvider`,
 * `CommandPaletteProvider`, `AssistantOverlay`, or `NewAccountHologramWelcome`.
 */

import { Stack } from 'expo-router/stack';
import * as SplashScreen from 'expo-splash-screen';
import { lazy, Suspense, useEffect } from 'react';

import { AssistantOverlay } from '@/components/assistant/assistant-overlay';
import { CommandPaletteProvider } from '@/components/command-palette';
import { SectionErrorBoundary } from '@/components/ui/section-error-boundary';
import { SyncStatusBanner } from '@/components/ui/sync-status-banner';
import { WorkspaceLoading } from '@/components/ui/workspace-loading';
import { useAuth } from '@/store/auth-store';
import { ClassStoreProvider, useClassStore } from '@/store/class-store';
import { DecorProvider } from '@/store/decor-store';
import { SavedProvider } from '@/store/saved-store';

const LazyHologramWelcome = lazy(() =>
  import('@/components/new-account-hologram-welcome').then((m) => ({
    default: m.NewAccountHologramWelcome,
  })),
);

function WorkspaceStack() {
  const { ready } = useClassStore();

  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => {});
  }, [ready]);

  if (!ready) return <WorkspaceLoading label="Đang đồng bộ dữ liệu lớp 10T4..." />;

  return (
    <CommandPaletteProvider>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name={'(tabs)'} />
        <Stack.Screen name={'student/[id]'} />
        <Stack.Screen name={'insights'} />
        <Stack.Screen name={'studio'} />
        <Stack.Screen name={'creative'} />
        <Stack.Screen name={'seating'} />
        <Stack.Screen name={'kudos'} />
        <Stack.Screen name={'resources'} />
        <Stack.Screen name={'focus'} />
        <Stack.Screen name={'attendance'} />
        <Stack.Screen name={'announcements'} />
        <Stack.Screen name={'randomizer'} />
        <Stack.Screen name={'fund'} />
        <Stack.Screen name={'schedule'} />
        <Stack.Screen name={'polls'} />
        <Stack.Screen name={'tasks'} />
        <Stack.Screen name={'feedback'} />
        <Stack.Screen name={'members'} />
        <Stack.Screen name={'gallery'} />
        <Stack.Screen name={'saved'} />
        <Stack.Screen name={'study'} options={{ headerShown: false }} />
        <Stack.Screen name={'auth-callback'} options={{ headerShown: false }} />
        <Stack.Screen name={'student-form'} options={{ presentation: 'modal' }} />
        <Stack.Screen name={'teacher-form'} options={{ presentation: 'modal' }} />
        <Stack.Screen name={'entry-form'} options={{ presentation: 'modal' }} />
        <Stack.Screen name={'bulk-students'} options={{ presentation: 'modal' }} />
      </Stack>
      <SyncStatusBanner />
      <SectionErrorBoundary compact title={'Trợ lý 10T4'}>
        <AssistantOverlay />
      </SectionErrorBoundary>
    </CommandPaletteProvider>
  );
}

export default function AuthenticatedWorkspace() {
  const { isNewAccountWelcomePending } = useAuth();

  return (
    <DecorProvider>
      <ClassStoreProvider>
        <SavedProvider>
          <WorkspaceStack />
          {isNewAccountWelcomePending ? (
            <SectionErrorBoundary compact title={'Thẻ chào mừng'}>
              <Suspense fallback={null}>
                <LazyHologramWelcome />
              </Suspense>
            </SectionErrorBoundary>
          ) : null}
        </SavedProvider>
      </ClassStoreProvider>
    </DecorProvider>
  );
}
