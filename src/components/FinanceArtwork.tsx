import React from 'react';
import { ShoppingOutlined, WalletOutlined, HomeOutlined, CarOutlined, FileTextOutlined, FileAddOutlined,
  MailOutlined, FundOutlined, CreditCardOutlined, GiftOutlined, ClockCircleOutlined, SearchOutlined,
  SlidersOutlined, SwapOutlined, ReadOutlined, CoffeeOutlined, ThunderboltOutlined } from '@ant-design/icons';

const marks = {
  bag: ShoppingOutlined, wallet: WalletOutlined, home: HomeOutlined, car: CarOutlined,
  receipt: FileTextOutlined, file: FileAddOutlined, mail: MailOutlined, trade: FundOutlined,
  card: CreditCardOutlined, gift: GiftOutlined, pending: ClockCircleOutlined, search: SearchOutlined,
  filters: SlidersOutlined, transfer: SwapOutlined, book: ReadOutlined, dining: CoffeeOutlined,
  bolt: ThunderboltOutlined,
};
type Mark = keyof typeof marks;
const byCategory:Record<string,Mark> = {
  '支付红包与减免':'gift','房贷':'home','房租':'home','物业费':'home','车贷':'car','停车费':'car',
  '工资与其他收入':'wallet','退款':'transfer','转账与其他还款':'transfer','其他待分类':'pending','日常消费':'bag',
};

export function billMark(category:string, description:string):Mark {
  if (/基金|证券|理财/.test(description)) return 'trade';
  if (category==='日常消费') {
    if (/午餐|早餐|晚餐|餐厅|餐饮/.test(description)) return 'dining';
    if (/地铁|公交|高铁/.test(description)) return 'car';
    if (/书籍|书店|购书/.test(description)) return 'book';
    if (/电费/.test(description)) return 'bolt';
  }
  return byCategory[category] || 'receipt';
}

export function FinanceMark({name}:{name:Mark}) {
  const Icon=marks[name];
  return <span className={'finance-mark finance-mark--'+name} aria-hidden="true"><Icon/></span>;
}

export function LakeScene() {
  return <svg className="finance-lake" viewBox="0 0 340 120" aria-hidden="true" preserveAspectRatio="none">
    <circle cx="241" cy="42" r="18" fill="#edbb85"/>
    <path fill="#d5e5dc" d="M0 78Q22 60 35 62T73 58L91 52 103 54 137 38 151 42 162 39 211 62 228 58 256 65 300 40 340 44V120H0Z"/>
    <path fill="#bdd5ca" d="M0 60 38 72 67 69 95 78 128 73 151 62 166 61 176 55 199 65 227 68 259 61 273 52 284 53 299 44 322 40 340 33V120H0Z"/>
    <path fill="#97bbaf" d="M0 86 39 78 59 79 83 84 101 81 121 84 157 81 193 84 225 75 245 76 285 64 303 60 312 54 340 50V120H0Z"/>
    <path fill="#e3eee7" d="M0 86Q110 88 340 81V120H0Z"/>
    <path fill="#709e94" d="M0 62Q18 64 33 76L47 78 68 87 107 93Q90 96 0 97ZM340 68 313 75 304 80 287 83 267 92 251 95H340Z"/>
    <path fill="#42776f" d="M0 81 21 86 42 95 73 99 86 101H0ZM340 84 322 88 307 96 280 100 264 103H340Z"/>
    <path stroke="#f9fbf6" strokeWidth="1.4" strokeLinecap="round" d="M16 104h80m-43 5h64m151-3h51m-104-15h34m-93 24h67m-8-7h28"/>
    <path stroke="#486d66" fill="none" strokeLinecap="round" strokeWidth="1.4" d="M192 27q5 0 7 4 2-4 7-5m-30 5q4 0 5 3 2-3 5-3m24-12q3 0 4 2 1-3 4-3"/>
    <path fill="#355e59" d="M146 99q15 3 32 0l-6 4h-20zM159 98l6-13v13z"/>
    <path stroke="#355e59" d="M166 84v17"/>
  </svg>;
}