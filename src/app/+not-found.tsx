import Ionicons from '@expo/vector-icons/Ionicons';
import { router, usePathname } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Screen } from '@/components/ui/screen';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { activateShieldLock, isHoneypotDecoyPath } from '@/lib/client-shield';
import { isServerSecurityEnabled, reportSecurityTrapRemote } from '@/lib/server-security';
import { useAuth } from '@/store/auth-store';

/**
 * Catch-all Not-Found & Active Honeypot Decoy Trap screen.
 *
 * - Normal user route typos see a friendly 404 screen with a 1-tap return home.
 * - Attackers / AI bots probing classic decoy routes (`/wp-admin`, `/.env`,
 *   `/phpmyadmin`, `/api/internal-admin-dump`, `/backup/class10t4-secrets.json`)
 *   immediately trigger `security-trap` (server IP ban + critical audit log +
 *   full-screen lockdown). GVCN accounts get a safe test confirmation instead.
 */
export default function NotFoundOrHoneypotScreen() {
  const pathname = usePathname();
  const theme = useTheme();
  const auth = useAuth();
  const trippedRef = useRef(false);
  const [teacherTrapNotice, setTeacherTrapNotice] = useState<string | null>(null);

  const isDecoy = isHoneypotDecoyPath(pathname);
  const isTeacherAccount = isServerSecurityEnabled()
    ? auth.hasSupabaseAuth && auth.accountRole === 'teacher'
    : auth.accountRole === 'teacher' || auth.profile?.role === 'teacher';

  useEffect(() => {
    if (!isDecoy || trippedRef.current) return;
    trippedRef.current = true;

    const cleanPath = pathname || '/unknown-trap';

    if (isTeacherAccount) {
      void reportSecurityTrapRemote({
        trapType: 'decoy_route',
        path: cleanPath,
        signals: ['decoy_route_probe'],
      }).then((res) => {
        setTeacherTrapNotice(
          `GVCN Test Mode: Đã ghi nhận bẫy Honeypot tại "${cleanPath}" (${res.incidentId ?? 'local'}) mà không khóa tài khoản GVCN.`,
        );
      });
      return;
    }

    activateShieldLock({
      category: 'honeypot_trap',
      reason: `Phát hiện dò quét đường dẫn bẫy bảo mật (${cleanPath}). Phiên truy cập đã bị khóa.`,
      signals: ['decoy_route_probe'],
    });

    void reportSecurityTrapRemote({
      trapType: 'decoy_route',
      path: cleanPath,
      signals: ['decoy_route_probe'],
    }).then((res) => {
      if (res.incidentId || res.bannedUntilMs) {
        activateShieldLock({
          category: 'honeypot_trap',
          reason: `Phát hiện dò quét đường dẫn bẫy bảo mật (${cleanPath}). Phiên truy cập đã bị khóa.`,
          incidentId: res.incidentId,
          bannedUntilMs: res.bannedUntilMs ?? undefined,
          signals: ['decoy_route_probe'],
        });
      }
    });
  }, [isDecoy, isTeacherAccount, pathname]);

  return (
    <Screen withTabBar={false}>
      <View style={styles.center}>
        <Card style={styles.card}>
          <View
            style={[
              styles.iconCircle,
              { backgroundColor: isDecoy ? theme.successSoft : theme.accentSoft },
            ]}>
            <Ionicons
              name={isDecoy ? 'shield-checkmark' : 'compass-outline'}
              size={34}
              color={isDecoy ? theme.success : theme.accent}
            />
          </View>
          {isDecoy ? (
            <Badge
              label={'SHIELD V2 · HONEYPOT TEST'}
              color={'success'}
              soft={'successSoft'}
              icon={'shield-checkmark'}
            />
          ) : null}
          <Text style={[styles.title, { color: theme.text }]}>
            {isDecoy ? 'Bẫy Honeypot đang hoạt động' : 'Không tìm thấy trang'}
          </Text>
          <Text style={[styles.sub, { color: theme.textSecondary }]}>
            {teacherTrapNotice ||
              (isDecoy
                ? 'Đường dẫn này là bẫy phát hiện hacker & AI bot. Hệ thống đã ghi nhận sự kiện an toàn.'
                : 'Đường dẫn bạn truy cập không tồn tại trong ứng dụng Lớp 10T4.')}
          </Text>
          <Button
            label={'Quay về Trang chủ 10T4'}
            icon={'home-outline'}
            onPress={() => router.replace('/' as never)}
          />
        </Card>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.five,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.four,
  },
  iconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '900',
    textAlign: 'center',
  },
  sub: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
});
