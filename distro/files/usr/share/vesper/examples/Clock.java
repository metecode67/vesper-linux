// javac -d . Clock.java && java Clock
import java.awt.*;
import java.time.LocalTime;
import javax.swing.*;

public class Clock extends JPanel {
    private static final Color INK = new Color(0x11151b), AMBER = new Color(0xf4b266), ROSE = new Color(0xc8696b), DIM = new Color(0x5f6b7c);

    private void hand(Graphics2D g, double turn, double length, float width, Color c) {
        double a = 2 * Math.PI * turn - Math.PI / 2, r = Math.min(getWidth(), getHeight()) / 2.0;
        g.setStroke(new BasicStroke(width, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.setColor(c);
        g.drawLine(getWidth() / 2, getHeight() / 2, (int) (getWidth() / 2 + Math.cos(a) * r * length), (int) (getHeight() / 2 + Math.sin(a) * r * length));
    }

    @Override protected void paintComponent(Graphics g0) {
        super.paintComponent(g0);
        var g = (Graphics2D) g0;
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        double r = Math.min(getWidth(), getHeight()) / 2.0;
        for (int i = 0; i < 60; i++) {
            double a = Math.PI * i / 30, from = i % 5 == 0 ? .84 : .9;
            g.setStroke(new BasicStroke(i % 5 == 0 ? 3 : 1));
            g.setColor(DIM);
            g.drawLine((int) (getWidth() / 2 + Math.cos(a) * r * from), (int) (getHeight() / 2 + Math.sin(a) * r * from),
                       (int) (getWidth() / 2 + Math.cos(a) * r * .95), (int) (getHeight() / 2 + Math.sin(a) * r * .95));
        }
        var t = LocalTime.now();
        hand(g, (t.getHour() % 12 + t.getMinute() / 60.0) / 12, .5, 7, AMBER);
        hand(g, (t.getMinute() + t.getSecond() / 60.0) / 60, .75, 4, AMBER);
        hand(g, t.getSecond() / 60.0, .82, 2, ROSE);
    }

    public static void main(String[] args) {
        SwingUtilities.invokeLater(() -> {
            var clock = new Clock();
            clock.setBackground(INK);
            clock.setPreferredSize(new Dimension(280, 280));
            var f = new JFrame("Clock");
            f.setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);
            f.add(clock);
            f.pack();
            f.setVisible(true);
            new Timer(1000, e -> clock.repaint()).start();
        });
    }
}
