// Invite clients: the trainer's invite code with Copy and Share, plus a paste box that
// turns a client list exported from another coaching app into one Mail draft.
// Flow: fade in → show the code → copy/share it, or paste a list → open Mail with clients in BCC.
// Used by: the trainer stack (TrainerInviteClients route), opened from the Clients roster.

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Linking, Pressable, ScrollView, Share, StatusBar, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../../look-and-feel/lightDarkMode';
import TopHeader from '../../for-both/loading-and-header/TopHeader';
import { SHELL_SAFE_AREA_EDGES, FORM_SCROLL_PROPS, useShellBottomNavInset } from '../../navigation/bottomMenuSpacing';
import {
  MAX_EMAILS_PER_DRAFT,
  INVITE_SUBJECT,
  buildInviteMessage,
  findClientEmails,
  buildInviteMailUrl,
} from './inviteClientsText';

// ===== NAMED CONSTANTS =====

const PURPLE = '#C084FC';
const CYAN = '#06B6D4';
const INVITE_GRADIENT = [PURPLE, CYAN];
const BORDER_PAD = 0.35;
const SHELL_NAV_INSET = 24;
const EXTRA_SCROLL_PAD = 16;
const FADE_MS = 350;
const RISE_FROM = 10;

// Manipulate here: the switching steps shown under the code.
const SWITCH_STEPS = [
  'Get your client list. Most coaching apps, including TrueCoach, Trainerize and Everfit, let you export clients as a spreadsheet, or you can copy their emails.',
  'Paste it below. We pick out the email addresses and open one Mail draft with your invite. Clients are in BCC, so they can’t see each other.',
  'Clients download Coach Connect, sign up as a client and enter your code. They’re connected to you right away.',
  'Rebuild programs with the plan builder or AI plans, and paste notes or check-in forms into Documents.',
];

// ===== HELPER FUNCTIONS =====

/**
 * @param {boolean} isDark
 * @returns {object}
 */
function getCardTokens(isDark) {
  if (isDark) {
    return {
      cardBackground: '#141419',
      text2: 'rgba(255,255,255,0.92)',
      text3: 'rgba(255,255,255,0.72)',
      inputBg: 'rgba(255,255,255,0.03)',
    };
  }
  return {
    cardBackground: '#FFFFFF',
    text2: 'rgba(10,10,15,0.86)',
    text3: 'rgba(10,10,15,0.68)',
    inputBg: 'rgba(0,0,0,0.01)',
  };
}

function GradientCard({ borderColors, style, innerStyle, children }) {
  return (
    <LinearGradient colors={borderColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={style}>
      <View style={innerStyle}>{children}</View>
    </LinearGradient>
  );
}

/**
 * Extra room above the shell tab bar, or the home indicator when this screen owns the stack.
 * @param {boolean} embedShellBottomNav
 * @param {number} shellNavInset
 * @param {number} bottomInset
 * @returns {number}
 */
function inviteScrollBottomPad(embedShellBottomNav, shellNavInset, bottomInset) {
  if (embedShellBottomNav) return shellNavInset;
  return Math.max(bottomInset, EXTRA_SCROLL_PAD) + SHELL_NAV_INSET;
}

function SectionHeader({ title, styles: cardStyles }) {
  return (
    <View style={cardStyles.sectionHeaderRow}>
      <Text style={cardStyles.sectionHeader}>{title}</Text>
      <View style={cardStyles.sectionUnderline} />
    </View>
  );
}

function GradientButton({ label, onPress, disabled, styles: cardStyles }) {
  return (
    <Pressable
      style={({ pressed }) => [cardStyles.button, pressed && { transform: [{ scale: 0.98 }] }, disabled && { opacity: 0.5 }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
    >
      <LinearGradient colors={INVITE_GRADIENT} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={cardStyles.buttonInner}>
        <Text style={cardStyles.buttonText}>{label}</Text>
      </LinearGradient>
    </Pressable>
  );
}

function buildInviteStyles(isDark, cardTokens, scrollBottomPad) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: isDark ? '#0A0A0F' : '#FFFFFF' },
    scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: scrollBottomPad },
    heroOuter: { borderRadius: 16, padding: BORDER_PAD, marginBottom: 16 },
    heroInner: {
      borderRadius: 14,
      padding: 24,
      backgroundColor: cardTokens.cardBackground,
      alignItems: 'center',
      borderWidth: 0,
    },
    heroIconOuter: { width: 64, height: 64, borderRadius: 32, padding: BORDER_PAD, marginBottom: 14 },
    heroIconInner: {
      flex: 1,
      borderRadius: 30,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.03)',
      borderWidth: 0,
    },
    heroTitle: { fontSize: 32, fontWeight: '900', color: isDark ? '#FFFFFF' : '#1A1A2E', textAlign: 'center', marginBottom: 8, letterSpacing: -0.3 },
    heroSub: { fontSize: 15, fontWeight: '600', color: cardTokens.text2, textAlign: 'center', lineHeight: 21 },
    sectionHeaderRow: { marginTop: 8, marginBottom: 12 },
    sectionHeader: {
      fontSize: 12,
      fontWeight: '900',
      letterSpacing: 0.5,
      textTransform: 'uppercase',
      color: cardTokens.text3,
    },
    sectionUnderline: { width: 22, height: 1.5, backgroundColor: PURPLE, marginTop: 8, borderRadius: 999 },
    cardOuter: { borderRadius: 14, padding: BORDER_PAD, marginBottom: 12 },
    cardInner: { borderRadius: 12, padding: 16, backgroundColor: cardTokens.cardBackground, borderWidth: 0 },
    cardTitle: { fontSize: 16, fontWeight: '900', color: isDark ? '#FFFFFF' : '#0A0A0F', marginBottom: 8, letterSpacing: -0.2 },
    body: { fontSize: 14, fontWeight: '600', color: cardTokens.text2, lineHeight: 22 },
    bullet: { fontSize: 14, fontWeight: '600', color: cardTokens.text2, lineHeight: 22, marginBottom: 8 },
    code: { fontSize: 32, fontWeight: '900', color: isDark ? '#FFFFFF' : '#0A0A0F', letterSpacing: 4, textAlign: 'center', marginVertical: 8 },
    input: {
      borderWidth: 0.5,
      borderColor: 'rgba(192,132,252,0.20)',
      borderRadius: 10,
      paddingHorizontal: 14,
      color: isDark ? '#FFFFFF' : '#0A0A0F',
      backgroundColor: cardTokens.inputBg,
      marginTop: 10,
      minHeight: 120,
      paddingTop: 12,
      paddingBottom: 12,
      textAlignVertical: 'top',
    },
    helper: { fontSize: 12, fontWeight: '600', color: cardTokens.text3, marginTop: 10, lineHeight: 17 },
    buttonRow: { flexDirection: 'row', gap: 12, marginTop: 14 },
    buttonRowItem: { flex: 1 },
    buttonWrap: { marginTop: 14 },
    button: { borderRadius: 999, overflow: 'hidden' },
    buttonInner: { height: 48, alignItems: 'center', justifyContent: 'center' },
    buttonText: { fontSize: 14, fontWeight: '900', color: '#FFFFFF', letterSpacing: 0.3 },
  });
}

// ===== MAIN FUNCTION =====

/**
 * @param {{ onClose: Function, inviteCode?: string|null, onContactSupport?: Function, embedShellBottomNav?: boolean }} props
 */
export default function InviteClientsScreen({ onClose, inviteCode, onContactSupport, embedShellBottomNav = false }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const shellNavInset = useShellBottomNavInset(SHELL_NAV_INSET);
  const scrollBottomPad = inviteScrollBottomPad(embedShellBottomNav, shellNavInset, insets.bottom);
  const cardTokens = getCardTokens(isDark);
  const styles = buildInviteStyles(isDark, cardTokens, scrollBottomPad);
  const code = typeof inviteCode === 'string' ? inviteCode.trim() : '';
  const inviteMessage = code ? buildInviteMessage(code) : '';

  const [pastedList, setPastedList] = useState('');
  const [nextBatchStart, setNextBatchStart] = useState(0);
  const foundEmails = findClientEmails(pastedList);

  const fade = useRef(new Animated.Value(0)).current;
  const rise = useRef(new Animated.Value(RISE_FROM)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(fade, { toValue: 1, duration: FADE_MS, useNativeDriver: true }),
      Animated.timing(rise, { toValue: 0, duration: FADE_MS, useNativeDriver: true }),
    ]).start();
  }, [fade, rise]);

  function changePastedList(text) {
    setPastedList(text);
    setNextBatchStart(0);
  }

  async function copyCode() {
    try {
      await Clipboard.setStringAsync(code);
      Alert.alert('Copied', `Your code ${code} is on the clipboard.`);
    } catch {
      Alert.alert('Could not copy', `Your code is ${code}.`);
    }
  }

  async function shareInvite() {
    try {
      await Share.share({ message: inviteMessage, title: INVITE_SUBJECT });
    } catch {
      Alert.alert('Could not open sharing', 'Copy your code instead and send it in a message.');
    }
  }

  async function emailInvites() {
    if (!foundEmails.length) {
      Alert.alert('No emails found', 'Paste your client list, or a column of email addresses, first.');
      return;
    }
    const batch = foundEmails.slice(nextBatchStart, nextBatchStart + MAX_EMAILS_PER_DRAFT);
    try {
      await Linking.openURL(buildInviteMailUrl(batch, inviteMessage));
      const afterBatch = nextBatchStart + batch.length;
      setNextBatchStart(afterBatch >= foundEmails.length ? 0 : afterBatch);
    } catch {
      Alert.alert('Mail did not open', 'Set up the Mail app, or use Share invite to send it another way.');
    }
  }

  const batchEnd = Math.min(nextBatchStart + MAX_EMAILS_PER_DRAFT, foundEmails.length);
  const emailButtonLabel =
    foundEmails.length > MAX_EMAILS_PER_DRAFT
      ? `Email clients ${nextBatchStart + 1}–${batchEnd} of ${foundEmails.length}`
      : 'Email my invite';
  const foundLine = foundEmails.length
    ? `${foundEmails.length} email ${foundEmails.length === 1 ? 'address' : 'addresses'} found.`
    : 'We only use the email addresses. Nothing you paste is saved.';

  return (
    <SafeAreaView style={styles.container} edges={SHELL_SAFE_AREA_EDGES}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.background} />
      <TopHeader title="Invite clients" skipTopSafeInset onBack={onClose} />

      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.scroll} {...FORM_SCROLL_PROPS} showsVerticalScrollIndicator>
        <Animated.View style={{ opacity: fade, transform: [{ translateY: rise }] }}>
          <GradientCard borderColors={INVITE_GRADIENT} style={styles.heroOuter} innerStyle={styles.heroInner}>
            <GradientCard borderColors={INVITE_GRADIENT} style={styles.heroIconOuter} innerStyle={styles.heroIconInner}>
              <Ionicons name="people-outline" size={34} color="#FFFFFF" />
            </GradientCard>
            <Text style={styles.heroTitle}>Bring your clients</Text>
            <Text style={styles.heroSub}>Moving from another coaching app? Send everyone your code in a few taps.</Text>
          </GradientCard>

          <SectionHeader title="Your invite code" styles={styles} />

          <GradientCard borderColors={INVITE_GRADIENT} style={styles.cardOuter} innerStyle={styles.cardInner}>
            {code ? (
              <>
                <Text style={styles.code} selectable accessibilityLabel={`Your invite code is ${code.split('').join(' ')}`}>
                  {code}
                </Text>
                <Text style={styles.helper}>Clients enter this code when they sign up, and they’re connected to you.</Text>
                <View style={styles.buttonRow}>
                  <View style={styles.buttonRowItem}>
                    <GradientButton label="Copy code" onPress={copyCode} styles={styles} />
                  </View>
                  <View style={styles.buttonRowItem}>
                    <GradientButton label="Share invite" onPress={shareInvite} styles={styles} />
                  </View>
                </View>
              </>
            ) : (
              <>
                <Text style={styles.cardTitle}>No invite code on your account yet</Text>
                <Text style={styles.body}>Contact support and we’ll add one, so clients can connect to you.</Text>
                {typeof onContactSupport === 'function' ? (
                  <View style={styles.buttonWrap}>
                    <GradientButton label="Contact support" onPress={onContactSupport} styles={styles} />
                  </View>
                ) : null}
              </>
            )}
          </GradientCard>

          <SectionHeader title="Switching apps" styles={styles} />

          <GradientCard borderColors={INVITE_GRADIENT} style={styles.cardOuter} innerStyle={styles.cardInner}>
            <Text style={styles.cardTitle}>Coming from TrueCoach, Trainerize or Everfit?</Text>
            {SWITCH_STEPS.map((step, index) => (
              <Text key={step} style={[styles.bullet, index === SWITCH_STEPS.length - 1 ? { marginBottom: 0 } : null]}>
                {index + 1}. {step}
              </Text>
            ))}
          </GradientCard>

          {code ? (
            <GradientCard borderColors={INVITE_GRADIENT} style={styles.cardOuter} innerStyle={styles.cardInner}>
              <Text style={styles.cardTitle}>Paste your client list</Text>
              <Text style={styles.body}>Paste a spreadsheet export, a column of emails, or a typed list.</Text>
              <TextInput
                value={pastedList}
                onChangeText={changePastedList}
                placeholder={'name,email\nAlex Rivera,alex@example.com'}
                placeholderTextColor={cardTokens.text3}
                style={styles.input}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel="Client list"
              />
              <Text style={styles.helper}>{foundLine}</Text>
              <View style={styles.buttonWrap}>
                <GradientButton label={emailButtonLabel} onPress={emailInvites} disabled={!foundEmails.length} styles={styles} />
              </View>
            </GradientCard>
          ) : null}
        </Animated.View>
      </ScrollView>
    </SafeAreaView>
  );
}
