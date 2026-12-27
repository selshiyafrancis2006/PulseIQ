export const EMPTY_OPTIONS = {
  logo_url: '',
  accent_color: '',
  support_url: '',
  show_response_times: false,
  allow_subscribers: false,
};

export const toOptions = (page) => ({
  logo_url: page?.logo_url || '',
  accent_color: page?.accent_color || '',
  support_url: page?.support_url || '',
  show_response_times: Boolean(page?.show_response_times),
  allow_subscribers: Boolean(page?.allow_subscribers),
});
