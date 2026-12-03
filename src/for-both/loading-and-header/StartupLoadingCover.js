// Boot loading lock — one overlay stays mounted for the whole cold start.
// Look: neo-brutal light. Off-white dotted paper, the CC logo in a chunky bordered card,
//       "COACH CONNECT" in Outfit, and a thick outlined bar with a sliding brand gradient.
// Flow: provider counts locks → screens acquire/release → overlay opacity toggles; the bar keeps sliding.
// Used by: App.js (provider + overlay), LoginGate and ClientAppStart (lock while that tree is booting).

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Animated, Easing, Image, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import Reanimated, {
  cancelAnimation,
  Easing as ReanimatedEasing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';
import { getBrandLogoDetails } from '../../assets/logo/brandLogo';

// ===== NAMED CONSTANTS =====

// Starts at 1 so the overlay is visible on first paint, before any screen acquires a lock.
const INITIAL_LOCK_COUNT = 1;
const STATUS_BAR_STYLE_DARK = 'dark-content';
const BRAND_WORDMARK = 'COACH CONNECT';
const BRAND_TAGLINE = 'One day, or day one?';

// Manipulate here: colors (match the app's light theme in colorPalette.js).
const PAPER_COLOR = '#F2F2F0';
const INK_COLOR = '#0A0A0A';
const CARD_COLOR = '#FFFFFF';
const MUTED_TEXT_COLOR = '#575757';
const PAPER_DOT_COLOR = 'rgba(10,10,10,0.12)';
const BRAND_GRADIENT_COLORS = ['#6206F1', '#BF25B9', '#EB2D85', '#FF6A1F'];

// Manipulate here: sizes of the logo card and the loading bar.
const LOGO_CARD_SIZE = 168;
const LOGO_WIDTH = 120;
const HARD_SHADOW_OFFSET = 7;
const LOADING_BAR_WIDTH = 210;
const LOADING_BAR_HEIGHT = 24;
const LOADING_BAR_BORDER = 4;
const SLIDER_SHARE_OF_BAR = 0.42;
const PAPER_DOT_SPACING = 24;
const PAPER_DOT_RADIUS = 1.6;

// Manipulate here: animation timing.
const SLIDER_LOOP_MS = 1200;
const CARD_POP_IN_MS = 420;
const CARD_START_SCALE = 0.86;
const TEXT_FADE_IN_MS = 260;

// vocab: createContext = shared acquire/release/visible bag for every screen under the provider
const StartupLoadingCoverContext = createContext({
  acquire: () => { },
  release: () => { },
  visible: true,
});

// ===== HELPER FUNCTIONS =====
// Provider, lock hook, and poster pieces sit here; the always-mounted overlay is MAIN below.

/**
 * Holds the lock count and whether the shared overlay should show.
 * @param {{ children: * }} props
 */
export function StartupLoadingCoverProvider({ children }) {
  // vocab: useRef = mutable box that survives re-renders without painting again
  const lockCountRef = useRef(INITIAL_LOCK_COUNT);
  // vocab: useState = React state; changing it re-paints children that read `visible`
  const [overlayVisible, setOverlayVisible] = useState(true);

  // vocab: useCallback = stable function identity so child effects do not re-fire every paint
  const acquire = useCallback(() => {
    lockCountRef.current += 1;
    setOverlayVisible(true);
  }, []);

  const release = useCallback(() => {
    const countAfterRelease = lockCountAfterOneRelease(lockCountRef.current);
    lockCountRef.current = countAfterRelease;
    const atLeastOneHolderRemains = countAfterRelease > 0;
    setOverlayVisible(atLeastOneHolderRemains);
  }, []);

  // vocab: useMemo = rebuild the context value only when acquire/release/visible change
  const contextValue = useMemo(
    () => ({
      acquire,
      release,
      visible: overlayVisible,
    }),
    [acquire, release, overlayVisible],
  );

  // 1. acquire adds a holder; release drops one; visible means "at least one holder".
  // 2. Share acquire, release, and visible with every child under this provider.
  return (
    <StartupLoadingCoverContext.Provider value={contextValue}>
      {children}
    </StartupLoadingCoverContext.Provider>
  );
}

/**
 * Read acquire / release / visible from the boot overlay provider.
 * @returns {{ acquire: Function, release: Function, visible: boolean }}
 */
export function useStartupLoadingCover() {
  // vocab: useContext = read the nearest StartupLoadingCoverProvider value
  return useContext(StartupLoadingCoverContext);
}

/**
 * Hold the boot overlay while `active` is true.
 * @param {boolean} active
 */
export function useStartupLoadingCoverLock(active) {
  const { acquire, release } = useStartupLoadingCover();
  const isHoldingCoverRef = useRef(false);

  // vocab: useLayoutEffect = run before paint so the overlay is on before the first frame
  useLayoutEffect(() => {
    applyActiveFlagToCoverLock(active, isHoldingCoverRef, acquire, release);
    return () => dropCoverLockIfStillHeld(isHoldingCoverRef, release);
  }, [active, acquire, release]);
}

/** Off-white paper with a soft dot grid behind everything. */
function DottedPaperBackground() {
  // vocab: Pattern = one tile (a single dot) that SVG repeats across the whole Rect
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <Pattern id="paperDots" width={PAPER_DOT_SPACING} height={PAPER_DOT_SPACING} patternUnits="userSpaceOnUse">
          <Circle cx={PAPER_DOT_SPACING / 2} cy={PAPER_DOT_SPACING / 2} r={PAPER_DOT_RADIUS} fill={PAPER_DOT_COLOR} />
        </Pattern>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill="url(#paperDots)" />
    </Svg>
  );
}

/** The CC logo in a white card with a thick border and a hard black shadow. Pops in once. */
function LogoCard() {
  const popInProgress = useRef(new Animated.Value(0)).current;

  // vocab: useEffect = start the pop-in after the first paint
  useEffect(() => {
    const popInAnimation = buildCardPopInAnimation(popInProgress);
    popInAnimation.start();
    return () => popInAnimation.stop();
  }, [popInProgress]);

  const logoDetails = getBrandLogoDetails(true);
  const logoHeight = LOGO_WIDTH / logoDetails.aspect;
  const popInStyle = popInStyleFromProgress(popInProgress);

  return (
    <Animated.View style={[styles.logoCardWrap, popInStyle]}>
      <View style={styles.logoCardShadow} />
      <View style={styles.logoCard}>
        <Image source={logoDetails.source} style={{ width: LOGO_WIDTH, height: logoHeight }} resizeMode="contain" />
      </View>
    </Animated.View>
  );
}

/**
 * Text that fades in once the custom fonts are ready, so it never flashes in the system font.
 * @param {{ fontsReady: boolean, style: any, children: string }} props
 */
function FontSafeText({ fontsReady, style, children }) {
  const fadeInProgress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!fontsReady) return;
    Animated.timing(fadeInProgress, { toValue: 1, duration: TEXT_FADE_IN_MS, useNativeDriver: true }).start();
  }, [fontsReady, fadeInProgress]);

  // Before the fonts load, hold the space with invisible system-font text (never ask for Outfit early).
  if (!fontsReady) {
    return <Text style={[style, styles.invisibleText, { fontFamily: undefined }]}>{children}</Text>;
  }
  return <Animated.Text style={[style, { opacity: fadeInProgress }]}>{children}</Animated.Text>;
}

/** Thick outlined bar with a brand-gradient piece sliding through it on a loop. */
function SlidingGradientBar() {
  const insideWidth = LOADING_BAR_WIDTH - LOADING_BAR_BORDER * 2;
  const sliderWidth = insideWidth * SLIDER_SHARE_OF_BAR;
  // vocab: useSharedValue = a number that lives on the UI thread (Reanimated), so the loop never stutters
  const slidePosition = useSharedValue(-sliderWidth);

  useEffect(() => {
    // vocab: withRepeat(..., -1) = loop forever; each lap slides fully hidden-left → fully hidden-right
    slidePosition.value = withRepeat(
      withTiming(insideWidth, { duration: SLIDER_LOOP_MS, easing: ReanimatedEasing.inOut(ReanimatedEasing.quad) }),
      -1,
      false,
    );
    return () => cancelAnimation(slidePosition);
  }, [slidePosition, insideWidth]);

  // vocab: useAnimatedStyle = style that updates every frame from the shared value
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateX: slidePosition.value }] }));

  return (
    <View style={styles.barWrap}>
      <View style={styles.barShadow} />
      <View style={styles.barTrack}>
        <Reanimated.View style={[{ width: sliderWidth, height: '100%' }, slideStyle]}>
          <LinearGradient
            colors={BRAND_GRADIENT_COLORS}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.sliderFill}
          />
        </Reanimated.View>
      </View>
    </View>
  );
}

// ===== MAIN FUNCTION =====

/**
 * Always mounted. Opacity toggles only — the bar keeps sliding underneath.
 * @param {{ fontsReady?: boolean }} props - App.js passes whether Outfit has loaded.
 * @returns {React.ReactElement}
 */
export function StartupLoadingCoverOverlay({ fontsReady = false }) {
  const { visible } = useStartupLoadingCover();
  const overlayIsHidden = !visible;
  const blockTouches = visible;
  const overlayStyleList = [styles.overlay];
  if (overlayIsHidden) {
    overlayStyleList.push(styles.hidden);
  }
  const touchMode = blockTouches ? 'auto' : 'none';

  // 1. Stay mounted; hide with opacity so the bar never restarts when lockCount hits 0.
  // 2. Paper background, then logo card → wordmark → loading bar in the middle.
  // 3. Tagline sits at the bottom. Text waits for the fonts so it never flashes.
  return (
    <View
      style={overlayStyleList}
      pointerEvents={touchMode}
      collapsable={false}
    >
      <View style={styles.screen}>
        <DottedPaperBackground />
        <SafeAreaView style={styles.safeArea}>
          <StatusBar barStyle={STATUS_BAR_STYLE_DARK} />
          <View style={styles.centerColumn}>
            <LogoCard />
            <FontSafeText fontsReady={fontsReady} style={styles.wordmark}>{BRAND_WORDMARK}</FontSafeText>
            <SlidingGradientBar />
          </View>
          <FontSafeText fontsReady={fontsReady} style={styles.tagline}>{BRAND_TAGLINE}</FontSafeText>
        </SafeAreaView>
      </View>
    </View>
  );
}

/**
 * Suspense fallback that keeps the shared overlay locked.
 * @returns {React.ReactElement}
 */
export function BootSuspenseFallback() {
  // 1. Hold the overlay for the whole lazy load.
  // 2. Paint the same paper color underneath so nothing flashes behind the cover.
  useStartupLoadingCoverLock(true);
  return <View style={styles.fill} />;
}

// ===== PLUMBING — skip unless debugging =====

function lockCountAfterOneRelease(lockCount) {
  if (lockCount <= 0) {
    return 0;
  }
  return lockCount - 1;
}

function applyActiveFlagToCoverLock(active, isHoldingCoverRef, acquire, release) {
  const alreadyHolding = isHoldingCoverRef.current;

  if (active && !alreadyHolding) {
    acquire();
    isHoldingCoverRef.current = true;
    return;
  }

  if (!active && alreadyHolding) {
    release();
    isHoldingCoverRef.current = false;
  }
}

function dropCoverLockIfStillHeld(isHoldingCoverRef, release) {
  if (!isHoldingCoverRef.current) {
    return;
  }
  release();
  isHoldingCoverRef.current = false;
}

function buildCardPopInAnimation(popInProgress) {
  // vocab: Easing.back = overshoots a little at the end, so the card "pops" instead of sliding
  return Animated.timing(popInProgress, {
    toValue: 1,
    duration: CARD_POP_IN_MS,
    easing: Easing.out(Easing.back(1.6)),
    useNativeDriver: true,
  });
}

function popInStyleFromProgress(popInProgress) {
  // vocab: interpolate = map 0→1 progress into the real values (scale and opacity)
  const scale = popInProgress.interpolate({ inputRange: [0, 1], outputRange: [CARD_START_SCALE, 1] });
  const opacity = popInProgress.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1] });
  return { opacity, transform: [{ scale }] };
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    elevation: 9999,
  },
  hidden: {
    opacity: 0,
  },
  fill: {
    flex: 1,
    backgroundColor: PAPER_COLOR,
  },
  screen: {
    flex: 1,
    backgroundColor: PAPER_COLOR,
  },
  safeArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 40,
  },
  centerColumn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 30,
  },
  logoCardWrap: {
    width: LOGO_CARD_SIZE + HARD_SHADOW_OFFSET,
    height: LOGO_CARD_SIZE + HARD_SHADOW_OFFSET,
  },
  logoCardShadow: {
    position: 'absolute',
    left: HARD_SHADOW_OFFSET,
    top: HARD_SHADOW_OFFSET,
    width: LOGO_CARD_SIZE,
    height: LOGO_CARD_SIZE,
    borderRadius: 38,
    backgroundColor: INK_COLOR,
  },
  logoCard: {
    width: LOGO_CARD_SIZE,
    height: LOGO_CARD_SIZE,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: INK_COLOR,
    backgroundColor: CARD_COLOR,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordmark: {
    fontFamily: 'Outfit_700Bold',
    fontSize: 32,
    letterSpacing: 1,
    color: INK_COLOR,
  },
  invisibleText: {
    opacity: 0,
  },
  barWrap: {
    width: LOADING_BAR_WIDTH + 4,
    height: LOADING_BAR_HEIGHT + 4,
  },
  barShadow: {
    position: 'absolute',
    left: 4,
    top: 4,
    width: LOADING_BAR_WIDTH,
    height: LOADING_BAR_HEIGHT,
    borderRadius: 999,
    backgroundColor: INK_COLOR,
  },
  barTrack: {
    width: LOADING_BAR_WIDTH,
    height: LOADING_BAR_HEIGHT,
    borderRadius: 999,
    borderWidth: LOADING_BAR_BORDER,
    borderColor: INK_COLOR,
    backgroundColor: CARD_COLOR,
    overflow: 'hidden',
  },
  sliderFill: {
    flex: 1,
    borderRadius: 999,
  },
  tagline: {
    fontFamily: 'Outfit_600SemiBold',
    fontSize: 16,
    color: MUTED_TEXT_COLOR,
  },
});
