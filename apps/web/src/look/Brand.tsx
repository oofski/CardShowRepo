/** The name that the logo of the founder says (apps/web/logo). */
const ON_THE_LOGO = 'Dealt Cards';

/**
 * Our name at the top of the website and of the menu. With another one in the settings it stands there in letters. The
 * drawing comes with the styles, so it is there without a connection too, and a screen reader reads the name.
 */
export const Brand = ({ appName }: { appName: string }) =>
  appName === ON_THE_LOGO ? <span className="logo">{appName}</span> : appName;
