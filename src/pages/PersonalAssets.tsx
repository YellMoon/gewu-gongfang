import React from 'react';
import { createPortal } from 'react-dom';
import PersonalFinancePanel from '../components/PersonalFinancePanel';

export default function PersonalAssets({ navHost }: { navHost?: HTMLElement | null }) {
  return <PersonalFinancePanel renderNavigation={tabs => navHost ? createPortal(tabs, navHost) : tabs} />;
}
