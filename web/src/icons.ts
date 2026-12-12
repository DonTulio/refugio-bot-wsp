// Íconos Phosphor usados en el panel (importados uno a uno para no cargar la librería completa).

import i0 from '@phosphor-icons/core/assets/regular/house.svg?raw'
import i1 from '@phosphor-icons/core/assets/regular/list-checks.svg?raw'
import i2 from '@phosphor-icons/core/assets/regular/chats-circle.svg?raw'
import i3 from '@phosphor-icons/core/assets/regular/address-book.svg?raw'
import i4 from '@phosphor-icons/core/assets/regular/users-three.svg?raw'
import i5 from '@phosphor-icons/core/assets/regular/scroll.svg?raw'
import i6 from '@phosphor-icons/core/assets/regular/gear-six.svg?raw'
import i7 from '@phosphor-icons/core/assets/regular/sign-out.svg?raw'
import i8 from '@phosphor-icons/core/assets/regular/list.svg?raw'
import i9 from '@phosphor-icons/core/assets/regular/x.svg?raw'
import i10 from '@phosphor-icons/core/assets/regular/arrow-clockwise.svg?raw'
import i11 from '@phosphor-icons/core/assets/regular/magnifying-glass.svg?raw'
import i12 from '@phosphor-icons/core/assets/regular/wallet.svg?raw'
import i13 from '@phosphor-icons/core/assets/regular/warning.svg?raw'
import i14 from '@phosphor-icons/core/assets/regular/check-circle.svg?raw'
import i15 from '@phosphor-icons/core/assets/regular/clock.svg?raw'
import i16 from '@phosphor-icons/core/assets/regular/whatsapp-logo.svg?raw'
import i17 from '@phosphor-icons/core/assets/regular/user-circle.svg?raw'
import i18 from '@phosphor-icons/core/assets/regular/paper-plane-right.svg?raw'
import i19 from '@phosphor-icons/core/assets/regular/coins.svg?raw'
import i20 from '@phosphor-icons/core/assets/regular/bank.svg?raw'
import i21 from '@phosphor-icons/core/assets/regular/hourglass.svg?raw'
import i22 from '@phosphor-icons/core/assets/regular/caret-right.svg?raw'
import i23 from '@phosphor-icons/core/assets/regular/plus.svg?raw'
import i24 from '@phosphor-icons/core/assets/regular/download-simple.svg?raw'
import i25 from '@phosphor-icons/core/assets/regular/funnel.svg?raw'
import i26 from '@phosphor-icons/core/assets/regular/arrow-left.svg?raw'
import i27 from '@phosphor-icons/core/assets/regular/paperclip.svg?raw'
import i28 from '@phosphor-icons/core/assets/fill/poker-chip-fill.svg?raw'
import i29 from '@phosphor-icons/core/assets/regular/info.svg?raw'
import i30 from '@phosphor-icons/core/assets/regular/identification-card.svg?raw'

export const ICONS = {
  'house': i0,
  'list-checks': i1,
  'chats-circle': i2,
  'address-book': i3,
  'users-three': i4,
  'scroll': i5,
  'gear-six': i6,
  'sign-out': i7,
  'list': i8,
  'x': i9,
  'arrow-clockwise': i10,
  'magnifying-glass': i11,
  'wallet': i12,
  'warning': i13,
  'check-circle': i14,
  'clock': i15,
  'whatsapp-logo': i16,
  'user-circle': i17,
  'paper-plane-right': i18,
  'coins': i19,
  'bank': i20,
  'hourglass': i21,
  'caret-right': i22,
  'plus': i23,
  'download-simple': i24,
  'funnel': i25,
  'arrow-left': i26,
  'paperclip': i27,
  'poker-chip:fill': i28,
  'info': i29,
  'identification-card': i30,
} as const

export type IconName = keyof typeof ICONS
