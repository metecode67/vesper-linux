/*
 * notify: org.freedesktop.Notifications, what programs call to tell the user something.  The page shows it.
 *
 * D-Bus starts this with the first notification (distro/files/usr/share/dbus-1/services), and it ends some time after the
 * last.  To the page goes "n" ID \0 PROGRAM \0 TITLE \0 TEXT \0 URGENCY \0 MS \0 ICON \0 [KEY \0 LABEL \0]...; back comes a line
 * in /run/vesper/notify, by way of vesperd: "ID KEY" when a button was pressed, or "ID" when it was closed.
 */
#include <dbus/dbus.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define NAME "org.freedesktop.Notifications"
#define PATH "/org/freedesktop/Notifications"
#define PIPE "/run/vesper/notify"

static DBusConnection *bus;
static dbus_uint32_t last;
static int shown;		/* on the screen now */

static void tell(const char *b, size_t n)
{
	int f = open("/dev/hostctl", O_WRONLY | O_CLOEXEC);

	if (f >= 0) {
		(void)!write(f, b, n);
		close(f);
	}
}
static void add(char *b, size_t *n, size_t max, const char *s)
{
	size_t k = strlen(s);

	if (*n + k + 1 > max)
		k = *n + 1 < max ? max - *n - 1 : 0;
	memcpy(b + *n, s, k);
	*n += k;
	b[(*n)++] = 0;
}
static void closed(dbus_uint32_t id, dbus_uint32_t why)
{
	DBusMessage *m = dbus_message_new_signal(PATH, NAME, "NotificationClosed");

	dbus_message_append_args(m, DBUS_TYPE_UINT32, &id, DBUS_TYPE_UINT32, &why, DBUS_TYPE_INVALID);
	dbus_connection_send(bus, m, NULL);
	dbus_message_unref(m);
	if (shown)
		shown--;
}
static void pressed(dbus_uint32_t id, const char *key)
{
	DBusMessage *m = dbus_message_new_signal(PATH, NAME, "ActionInvoked");

	dbus_message_append_args(m, DBUS_TYPE_UINT32, &id, DBUS_TYPE_STRING, &key, DBUS_TYPE_INVALID);
	dbus_connection_send(bus, m, NULL);
	dbus_message_unref(m);
}
static const char *str(DBusMessageIter *i)
{
	const char *s = "";

	if (dbus_message_iter_get_arg_type(i) == DBUS_TYPE_STRING)
		dbus_message_iter_get_basic(i, &s);
	dbus_message_iter_next(i);
	return s;
}
/* Notify(s program, u replaces, s icon, s title, s text, as actions, a{sv} hints, i ms) -> u */
static DBusMessage *notify(DBusMessage *q)
{
	const char *program, *icon, *title, *text;
	char b[8192] = "n", num[16];
	dbus_uint32_t id = 0;
	dbus_int32_t ms = -1;
	DBusMessageIter i, a, e, v;
	unsigned char urgency = 1;
	DBusMessage *r;
	size_t n = 1;

	dbus_message_iter_init(q, &i);
	program = str(&i);
	if (dbus_message_iter_get_arg_type(&i) == DBUS_TYPE_UINT32)
		dbus_message_iter_get_basic(&i, &id);
	dbus_message_iter_next(&i);
	icon = str(&i);
	title = str(&i);
	text = str(&i);
	if (!id) {
		id = ++last;
		shown++;
	}
	dbus_message_iter_recurse(&i, &a);
	dbus_message_iter_next(&i);
	if (dbus_message_iter_get_arg_type(&i) == DBUS_TYPE_ARRAY)
		for (dbus_message_iter_recurse(&i, &e); dbus_message_iter_get_arg_type(&e) == DBUS_TYPE_DICT_ENTRY; dbus_message_iter_next(&e)) {
			DBusMessageIter kv;
			const char *k;

			dbus_message_iter_recurse(&e, &kv);
			k = str(&kv);
			dbus_message_iter_recurse(&kv, &v);
			if (!strcmp(k, "urgency") && dbus_message_iter_get_arg_type(&v) == DBUS_TYPE_BYTE)
				dbus_message_iter_get_basic(&v, &urgency);
		}
	dbus_message_iter_next(&i);
	if (dbus_message_iter_get_arg_type(&i) == DBUS_TYPE_INT32)
		dbus_message_iter_get_basic(&i, &ms);
	snprintf(num, sizeof(num), "%u", id);
	add(b, &n, sizeof(b), num);
	add(b, &n, sizeof(b), program);
	add(b, &n, sizeof(b), title);
	add(b, &n, sizeof(b), text);
	snprintf(num, sizeof(num), "%u", urgency);
	add(b, &n, sizeof(b), num);
	snprintf(num, sizeof(num), "%d", ms);
	add(b, &n, sizeof(b), num);
	add(b, &n, sizeof(b), icon);
	while (dbus_message_iter_get_arg_type(&a) == DBUS_TYPE_STRING)
		add(b, &n, sizeof(b), str(&a));
	tell(b, n);
	r = dbus_message_new_method_return(q);
	dbus_message_append_args(r, DBUS_TYPE_UINT32, &id, DBUS_TYPE_INVALID);
	return r;
}
static DBusHandlerResult serve(DBusConnection *c, DBusMessage *q, void *d)
{
	DBusMessage *r = NULL;

	if (dbus_message_is_method_call(q, NAME, "Notify")) {
		if (!dbus_message_has_signature(q, "susssasa{sv}i"))
			return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
		r = notify(q);
	} else if (dbus_message_is_method_call(q, NAME, "CloseNotification")) {
		dbus_uint32_t id = 0;
		char b[24];

		dbus_message_get_args(q, NULL, DBUS_TYPE_UINT32, &id, DBUS_TYPE_INVALID);
		tell(b, snprintf(b, sizeof(b), "n%u", id) + 1);
		closed(id, 3);
		r = dbus_message_new_method_return(q);
	} else if (dbus_message_is_method_call(q, NAME, "GetCapabilities")) {
		static const char *caps[] = { "body", "actions", "icon-static" }, **p = caps;

		r = dbus_message_new_method_return(q);
		dbus_message_append_args(r, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &p, 3, DBUS_TYPE_INVALID);
	} else if (dbus_message_is_method_call(q, NAME, "GetServerInformation")) {
		const char *name = "Vesper", *version = "1", *spec = "1.2";

		r = dbus_message_new_method_return(q);
		dbus_message_append_args(r, DBUS_TYPE_STRING, &name, DBUS_TYPE_STRING, &name, DBUS_TYPE_STRING, &version, DBUS_TYPE_STRING, &spec, DBUS_TYPE_INVALID);
	} else {
		return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
	}
	dbus_connection_send(c, r, NULL);
	dbus_message_unref(r);
	return DBUS_HANDLER_RESULT_HANDLED;
}
int main(void)
{
	static const DBusObjectPathVTable table = { .message_function = serve };
	struct pollfd p[2];
	int f, idle = 0;

	bus = dbus_bus_get(DBUS_BUS_SESSION, NULL);
	if (!bus || !dbus_connection_register_object_path(bus, PATH, &table, NULL) ||
	    dbus_bus_request_name(bus, NAME, DBUS_NAME_FLAG_DO_NOT_QUEUE, NULL) != DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER)
		return 1;
	mkfifo(PIPE, 0600);
	f = open(PIPE, O_RDWR | O_NONBLOCK | O_CLOEXEC);
	dbus_connection_get_unix_fd(bus, &p[0].fd);
	p[1].fd = f;
	p[0].events = p[1].events = POLLIN;
	while (dbus_connection_get_is_connected(bus) && idle < 10) {
		char b[512];
		ssize_t n;

		/* the first call came along with the answers that main() waited for, so before any waiting: */
		while (dbus_connection_dispatch(bus) == DBUS_DISPATCH_DATA_REMAINS)
			;
		dbus_connection_flush(bus);
		if (!poll(p, 2, 30000))
			idle = shown ? 0 : idle + 1;
		else
			idle = 0;
		dbus_connection_read_write(bus, 0);
		n = read(f, b, sizeof(b) - 1);
		for (char *l = b, *e; n > 0; l = e + 1) {
			b[n] = 0;
			e = strchr(l, '\n');
			if (!e)
				break;
			*e = 0;
			if (strchr(l, ' '))
				pressed(atoi(l), strchr(l, ' ') + 1);
			else
				closed(atoi(l), 2);
		}
	}
	return 0;
}
