import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  addMonths,
  dayTitle,
  monthOf,
  monthTitle,
  monthWeeks,
  WEEK,
  type Month,
} from '../calendar';
import { t } from '../i18n';
import { body } from '../type';
import { Button, colors, IconButton, NAV_BAR_ROOM, styles } from '../ui';

/**
 * SHF-15 (station redesign, Pick a day): a month of trading days, from the bottom of the screen. The
 * week starts on Monday; days after today cannot be picked; today is outlined and the picked day filled.
 * The phone's Back key closes it.
 * TODO(PRD-GAP): how far back a phone may read reports. Meanwhile any past day (README section 9, 1).
 */
export function DayPicker({
  today,
  picked,
  onPick,
  onClose,
}: {
  /** The trading day now, by server-corrected time. */
  today: string;
  picked: string;
  onPick: (day: string) => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState<Month>(monthOf(picked));
  const latest = month >= monthOf(today);
  return (
    <Modal testID="day-picker" transparent animationType="slide" visible onRequestClose={onClose}>
      <View style={sheet.ground}>
        <Pressable accessible={false} style={sheet.dim} onPress={onClose} />
        <View style={sheet.sheet}>
          <View style={sheet.head}>
            <IconButton
              label={t('reports.monthBefore')}
              onPress={() => setMonth(addMonths(month, -1))}
            >
              <MaterialCommunityIcons name="chevron-left" size={28} color={colors.ink} />
            </IconButton>
            <Text accessibilityRole="header" style={sheet.month}>
              {monthTitle(month)}
            </Text>
            {latest ? (
              <View style={sheet.spacer} />
            ) : (
              <IconButton
                label={t('reports.monthAfter')}
                onPress={() => setMonth(addMonths(month, 1))}
              >
                <MaterialCommunityIcons name="chevron-right" size={28} color={colors.ink} />
              </IconButton>
            )}
          </View>
          <View style={sheet.week}>
            {WEEK.map((name) => (
              <Text key={name} style={sheet.weekday}>
                {name}
              </Text>
            ))}
          </View>
          {monthWeeks(month).map((week, index) => (
            <View key={index} style={sheet.week}>
              {week.map((day, column) => {
                if (!day) return <View key={column} style={sheet.cell} />;
                const later = day > today;
                const on = day === picked;
                return (
                  <Pressable
                    key={day}
                    accessibilityRole="button"
                    accessibilityLabel={dayTitle(day, today)}
                    accessibilityState={{ disabled: later, selected: on }}
                    disabled={later}
                    onPress={() => onPick(day)}
                    style={({ pressed }) => [
                      sheet.cell,
                      day === today && sheet.today,
                      on && sheet.picked,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[sheet.day, later && sheet.later, on && sheet.dayPicked]}>
                      {Number(day.slice(8))}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
          <Text style={sheet.note}>{t('reports.calendarNote')}</Text>
          <Button title={t('common.cancel')} variant="secondary" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

// measurements.json "pick a day": the sheet 20 radius, 12/10/20 padding; weekdays 28 high at 14 sp;
// days 48 high at 17 sp, 12 radius.
const sheet = StyleSheet.create({
  ground: { flex: 1, justifyContent: 'flex-end' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: colors.ink, opacity: 0.5 },
  sheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 12,
    paddingHorizontal: 10,
    // The pack's 20, above Android's navigation bar, which the sheet is drawn under.
    paddingBottom: 20 + NAV_BAR_ROOM,
    gap: 12,
  },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  month: { ...body(600), fontSize: 18, color: colors.ink, flex: 1, textAlign: 'center' },
  spacer: { width: 48, height: 48 },
  week: { flexDirection: 'row' },
  weekday: {
    ...body(500),
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 4,
    color: colors.slate,
    textAlign: 'center',
  },
  cell: { flex: 1, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  today: { borderWidth: 2, borderColor: colors.ink },
  picked: { backgroundColor: colors.ink },
  day: { ...body(500), fontSize: 17, color: colors.ink },
  dayPicked: { ...body(600), color: colors.white },
  later: { color: colors.lineStrong },
  note: { ...body(400), fontSize: 15, color: colors.slate, textAlign: 'center' },
});
