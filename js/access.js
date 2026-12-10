export const PERMISSION_GROUPS = [
  ['Конструктор', [
    ['constructor', 'Открывать конструктор'],
    ['room', 'Вкладка «Помещение»'],
    ['catalog', 'Вкладка «Каталог»'],
    ['objects', 'Вкладка «Объекты»'],
    ['library', 'Вкладка «Библиотека»'],
    ['brief', 'Вкладка «ТЗ → ИИ»'],
    ['module1', 'Редактор модулей v1'],
    ['module2', 'Редактор модулей v2'],
    ['module3', 'Редактор модулей v3'],
    ['projectFiles', 'Создавать, открывать и сохранять локальные проекты'],
    ['importRoom', 'Импортировать eKKD в конструктор'],
    ['spec', 'Открывать спецификацию'],
    ['bazisExport', 'Выгружать проект в Базис'],
    ['csvExport', 'Выгружать CSV'],
    ['onecExport', 'Выгружать в 1С'],
  ]],
  ['Заказы', [
    ['orders', 'Открывать список заказов'],
    ['orderFiles', 'Просматривать и скачивать файлы заказа'],
    ['orderOpenFile', 'Открывать файл в программе Windows'],
    ['orderUpload', 'Добавлять файлы заказа'],
    ['orderScene', 'Открывать и редактировать сцену заказа'],
    ['orderSave', 'Сохранять сцену заказа'],
    ['orderExport', 'Выгружать скрипт Базиса'],
    ['orderAttach', 'Прикреплять модель Базиса'],
    ['orderModel', 'Скачивать модель Базиса'],
    ['orderStatus', 'Менять статус заказа'],
    ['orderChecklist', 'Открывать и заполнять чек-листы'],
    ['orderChecklistSend', 'Передавать чек-листы в 1С'],
  ]],
];

const constructor = PERMISSION_GROUPS[0][1].map(([key]) => key);
const orders = PERMISSION_GROUPS[1][1].map(([key]) => key);
export const PERMISSION_KEYS = [...constructor, ...orders];
export const DEFAULT_ROLES = [
  { id: 'admin', name: 'Администратор', permissions: PERMISSION_KEYS },
  { id: 'user', name: 'Пользователь', permissions: constructor },
  { id: 'tech', name: 'Техменеджер', permissions: ['room', ...orders] },
];

export function hasPermission(user, key) {
  const permissions = user?.permissions ?? DEFAULT_ROLES.find(({ id }) => id === user?.role)?.permissions;
  return permissions?.includes(key) ?? false;
}
